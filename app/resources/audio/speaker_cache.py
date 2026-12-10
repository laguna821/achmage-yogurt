"""Per-recording WeSpeaker vectors for changing cluster counts after deleting the original audio."""
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import sherpa_onnx as sherpa


def exclusive_turns(analysis):
    turns = analysis['speakers'] or [dict(span, speaker=0) for span in analysis['speech']]
    events = defaultdict(list)
    for turn in turns:
        start, end, label = turn['startMs'], turn['endMs'], turn['speaker']
        if end > start:
            events[start].append((label, 1))
            events[end].append((label, -1))
    spans, active = [], Counter()
    previous = 0
    for at in sorted(events):
        if at > previous and len(active) == 1:
            label = next(iter(active))
            if spans and spans[-1][1:] == [previous, label]:
                spans[-1][1] = at
            else:
                spans.append([previous, at, label])
        for label, change in events[at]:
            active[label] += change
            if not active[label]:
                del active[label]
        previous = at
    return spans


def write_features(path, pcm, analysis, original_count, model):
    extractor = sherpa.SpeakerEmbeddingExtractor(sherpa.SpeakerEmbeddingExtractorConfig(
        model=str(model), num_threads=2, provider='cpu'))
    bounds, vectors = [], []
    for start, end, _ in exclusive_turns(analysis):
        # Keep changes inside a long auto-labelled turn recoverable from local acoustic evidence.
        pieces = max(1, (end - start + 2499) // 2500)
        for i in range(pieces):
            left = start + (end - start) * i // pieces
            right = start + (end - start) * (i + 1) // pieces
            stream = extractor.create_stream()
            stream.accept_waveform(16000, pcm[left * 16:right * 16])
            stream.input_finished()
            if not extractor.is_ready(stream):
                continue
            vector = np.asarray(extractor.compute(stream), dtype=np.float32)
            norm = np.linalg.norm(vector)
            if vector.size != extractor.dim or not np.isfinite(norm) or norm < 1e-8:
                continue
            bounds.append((left, right))
            vectors.append(vector / norm)
    speech = [(s['startMs'], s['endMs']) for s in analysis['speech']]
    original = [(s['startMs'], s['endMs'], s['speaker']) for s in analysis['speakers']]
    path = Path(path)
    partial = path.with_suffix('.npz.part')
    with partial.open('wb') as dest:
        np.savez(dest, version=1, duration=analysis['durationMs'], original_count=original_count or -1,
                 speech=np.asarray(speech, dtype=np.int64).reshape(-1, 2),
                 original=np.asarray(original, dtype=np.int64).reshape(-1, 3),
                 bounds=np.asarray(bounds, dtype=np.int64).reshape(-1, 2),
                 vectors=np.asarray(vectors, dtype=np.float32).reshape(-1, extractor.dim))
    partial.replace(path)


def clustered(path, count):
    with np.load(path, allow_pickle=False) as cache:
        if cache['version'].item() != 1:
            raise ValueError('이 목소리 특징 캐시 버전을 읽을 수 없습니다.')
        duration = float(cache['duration'])
        speech = [dict(startMs=a, endMs=b) for a, b in cache['speech'].tolist()]
        if (count or -1) == cache['original_count'].item():
            spans = [dict(startMs=a, endMs=b, speaker=k) for a, b, k in cache['original'].tolist()]
            return dict(version=1, durationMs=duration, speech=speech, speakers=spans)
        bounds, vectors = cache['bounds'], cache['vectors']
    if vectors.ndim != 2 or bounds.shape != (len(vectors), 2) or not np.isfinite(vectors).all():
        raise ValueError('저장된 목소리 특징을 읽을 수 없습니다.')
    if len(vectors) < (count or 1):
        raise ValueError('지정한 인원을 구분할 수 있는 음성 구간이 부족합니다. 더 적은 화자 수를 선택하세요.')
    cluster = sherpa.FastClustering(sherpa.FastClusteringConfig(num_clusters=count or -1, threshold=0.5))
    # Sherpa builds a quadratic distance matrix. Bound it for multi-hour recordings.
    if len(vectors) <= 3072:
        labels = cluster(vectors)
    else:
        indices = np.linspace(0, len(vectors) - 1, 3072, dtype=np.int64)
        sample = vectors[indices]
        sample_labels = np.asarray(cluster(sample))
        centers = np.stack([sample[sample_labels == k].mean(axis=0) for k in range(int(sample_labels.max()) + 1)])
        centers /= np.maximum(np.linalg.norm(centers, axis=1, keepdims=True), 1e-8)
        labels = np.empty(len(vectors), dtype=np.int32)
        for start in range(0, len(vectors), 256):
            batch = vectors[start:start + 256]
            labels[start:start + len(batch)] = np.argmax(batch @ centers.T, axis=1)
        labels[indices] = sample_labels
    speakers, names = [], {}
    for (start, end), label in zip(bounds.tolist(), labels):
        speaker = names.setdefault(int(label), len(names))
        if speakers and speakers[-1]['endMs'] == start and speakers[-1]['speaker'] == speaker:
            speakers[-1]['endMs'] = end
        else:
            speakers.append(dict(startMs=start, endMs=end, speaker=speaker))
    return dict(version=1, durationMs=duration, speech=speech, speakers=speakers)
