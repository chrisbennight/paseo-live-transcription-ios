# Live transcription for Paseo on iPhone and iPad

This experimental [Paseo plugin](https://paseo.sh/docs/plugins) puts live speech into the regular iPhone or iPad message box in an existing chat. Pause speaking to fix a typo or move the cursor. The microphone stays on. New words go at the cursor or replace the selected text.

## Try it

In Settings → Plugins on your Paseo host, install `git:chrisbennight/paseo-live-transcription-ios`. Open a chat in the [iPhone or iPad app](https://apps.apple.com/us/app/paseo-remote-coding-agents/id6758887924) and tap Paseo’s microphone.

Tap the red square to finish and review, or the arrow to finish and send. Cancel discards the current spoken insertion. Words you already edited or moved away from stay in the draft.

This relies on undocumented behavior in Paseo 0.22.x. It needs intermediate transcripts from your provider. After an edit it matches earlier speech even when spacing changes. If the recognizer changes both the spelling and the number of words, the plugin falls back to the earlier word count and can repeat or skip a word. The inline version still needs [device testing](https://github.com/chrisbennight/paseo-live-transcription-ios/issues/1).

## Optional Parakeet server

Leave `PARAKEET_URL` unset to use Paseo's current dictation provider. To use
Parakeet, run the Paseo host with Node 24.24 or later. Set `PARAKEET_URL` to
the server's `wss://` origin. Set `PARAKEET_API_KEY_FILE` to the absolute path
of a private key file managed by the host's secret manager. The plugin reads
it at the start of each recording. If the path is unset, it uses
`PARAKEET_API_KEY` from the environment. Restart Paseo after changing
environment settings. Keep the key off the phone and tablet.

The host sends 24 kHz mono PCM16 to `/v1/realtime?intent=transcription` and
requires the [Hugging Face snapshot extension](https://github.com/huggingface/speech-to-speech/blob/main/src/speech_to_speech/api/openai_realtime/README.md#speculative-input-transcription-snapshots).
Each new guess replaces the previous one until you edit or move the cursor.
If the stream fails, stop and retry in Paseo. The plugin never sends a failed
stream to a second provider. The direct path still needs an iPhone and iPad
check with a live server.

## License

[Apache License 2.0](LICENSE)
