"""Local acoustic analysis only. No ASR weights, network, transcript or identity inference.

Input is private 16kHz mono float32 PCM produced once by the host. sherpa-onnx
uses Silero speech detection and pyannote segmentation + WeSpeaker embeddings.
Models and dependencies are pinned by manifest.json / prepare-audio.py.
"""
import argparse
import gc
import hashlib
import json
import os
from pathlib import Path

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--pcm', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    import numpy as np
    import sherpa_onnx as s
    models = Path(__file__).parent
    manifest = json.loads((models / 'manifest.json').read_text())
    for asset in manifest['assets']:
        if hashlib.sha256((models / asset['file']).read_bytes()).hexdigest() != asset['sha256']:
            raise RuntimeError('Audio analysis asset checksum mismatch: ' + asset['file'])
    pcm = np.memmap(args.pcm, dtype='<f4', mode='r')
    if not len(pcm):
        raise RuntimeError('Empty recording')
    def progress(stage, percent):
        print(json.dumps(dict(stage=stage, percent=round(percent))), flush=True)
    config = s.VadModelConfig()
    config.silero_vad.model = str(models / 'silero.onnx')
    config.silero_vad.threshold = 0.35
    config.silero_vad.min_speech_duration = 0.1
    config.silero_vad.min_silence_duration = 0.35
    config.silero_vad.max_speech_duration = 25
    config.sample_rate = 16000
    config.num_threads = 2
    vad = s.VoiceActivityDetector(config, buffer_size_in_seconds=60)
    speech = []
    def drain():
        while not vad.empty():
            front = vad.front
            speech.append(dict(startMs=round(front.start / 16), endMs=round((front.start + len(front.samples)) / 16)))
            vad.pop()
    last_percent = -1
    for start in range(0, len(pcm), 16000):
        vad.accept_waveform(pcm[start:start + 16000])
        drain()
        percent = int(start * 100 / len(pcm))
        if percent != last_percent:
            progress('vad', percent)
            last_percent = percent
    vad.flush()
    drain()
    del vad
    gc.collect()
    speakers = []
    # A VAD miss must not silently complete an empty transcript: the host retains
    # the whole recording as an uncertain fallback when no speech was detected.
    if speech:
        progress('speakers', 0)
        config = s.OfflineSpeakerDiarizationConfig(
            segmentation=s.OfflineSpeakerSegmentationModelConfig(
                pyannote=s.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(models / 'segmentation.onnx')),
                num_threads=2, provider='cpu'),
            embedding=s.SpeakerEmbeddingExtractorConfig(model=str(models / 'embedding.onnx'), num_threads=2, provider='cpu'),
            clustering=s.FastClusteringConfig(num_clusters=-1, threshold=0.5),
            min_duration_on=0.1, min_duration_off=0.35)
        if not config.validate():
            raise RuntimeError('Invalid speaker analysis configuration')
        diar = s.OfflineSpeakerDiarization(config)
        last_percent = -1
        def callback(done, total):
            nonlocal last_percent
            percent = int(done * 100 / max(1, total))
            if percent != last_percent:
                progress('speakers', percent)
                last_percent = percent
            return 0
        for r in diar.process(pcm, callback=callback).sort_by_start_time():
            speakers.append(dict(startMs=round(r.start * 1000), endMs=round(r.end * 1000), speaker=int(r.speaker)))
    result = dict(version=1, durationMs=len(pcm) / 16, speech=speech, speakers=speakers)
    out = Path(args.out)
    temp = out.with_suffix('.tmp')
    temp.write_text(json.dumps(result), encoding='utf8')
    temp.replace(out)
    progress('complete', 100)

if __name__ == '__main__':
    main()
