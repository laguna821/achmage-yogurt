# CPU audio analysis runtime

This bundle performs speech detection and speaker clustering alongside the selected transcription engine.

- sherpa-onnx 2.0.3: https://github.com/k2-fsa/sherpa-onnx (Apache-2.0; see sherpa-onnx-LICENSE).
- WeSpeaker ResNet34 embedding: https://github.com/wenet-e2e/wespeaker (Apache-2.0; see wespeaker-LICENSE).
- pyannote segmentation 3.0 ONNX conversion distributed by sherpa-onnx (MIT CNRS; see segmentation-LICENSE from the model archive).
- Silero VAD: https://github.com/snakers4/silero-vad (MIT; see silero-LICENSE).
- NumPy 2.5.5 and ONNX runtime dependencies: accompanying installed Python distribution metadata retains their license files.

Exact model download URLs and SHA256 values are in manifest.json. prepare-audio.py downloads and verifies these models at build time. No account or Hugging Face token is requested from the app user. The embedding is not a Korean ASR model and its language-independent speaker identity performance on Korean conversations is not a guarantee.
