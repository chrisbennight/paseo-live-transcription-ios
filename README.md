# Live transcription for Paseo on iPhone and iPad

This experimental [Paseo plugin](https://paseo.sh/docs/plugins) puts live speech into the regular iPhone or iPad message box, in an existing chat or on the New workspace screen. Pause speaking to fix a typo or move the cursor. The microphone stays on. New words go at the cursor or replace the selected text.

## Try it

In Settings → Plugins on your Paseo host, install `git:chrisbennight/paseo-live-transcription-ios`. Open a chat or New workspace in the [iPhone or iPad app](https://apps.apple.com/us/app/paseo-remote-coding-agents/id6758887924) and tap Paseo’s microphone.

Tap the red square to finish and review, or the arrow to finish and send. Cancel discards the current spoken insertion. Words you already edited or moved away from stay in the draft.

This relies on undocumented behavior in Paseo 0.22.x and 0.23.x. It needs intermediate transcripts from your provider. After an edit it matches earlier speech even when spacing changes. If the recognizer changes both the spelling and the number of words, the plugin falls back to the earlier word count and can repeat or skip a word. The inline version still needs [device testing](https://github.com/chrisbennight/paseo-live-transcription-ios/issues/1).

## Choose a transcription server

Open **Settings → Plugins → Live transcription for iOS** on your Paseo host.
Add a name, the full `wss://` URL (including any custom path) and an optional
model. For example, use `wss://speech.example.org/v1/realtime?intent=transcription`.
Supported URL options are `intent`, `model`, `language`, `version`, `api-version` and `deployment`.
Save, tap **Test** to check the connection from the host without sending
audio, then pick it under **Next recording**. Choose **Paseo built-in** to
use Paseo's provider. **Host default** follows the host configuration for
new recordings, preserving existing setups. Choose **Host Parakeet** to
pin the current host URL and require a new choice if that URL changes.

The choice is local to this device and host. Changing it leaves any current
recording on its original connection. Anyone with permission to manage
the host can see, edit and use its profiles. Renaming keeps the selection.
A selection stops working when its endpoint or model disappears. Restoring
the exact pair makes it available to those devices again.

Never enter a key in the app. For authentication, set `DICTATION_KEY_FILES`
on the host to a JSON object mapping each exact URL to an absolute private
key file path, then restart Paseo. For example:

```json
{"wss://speech.example.org/v1/realtime?intent=transcription":"/path/to/speech.key"}
```

Unlisted URLs receive no key. The plugin never reuses Parakeet credentials
for custom profiles. Use Node 24.24 or later on the host. Compatible servers
must accept 24 kHz mono PCM16, transcription sessions and explicit commit.
[Snapshots](https://github.com/huggingface/speech-to-speech/blob/main/src/speech_to_speech/api/openai_realtime/README.md#speculative-input-transcription-snapshots)
allow revisions. Otherwise the plugin displays incremental text if supplied.
A handshake alone cannot tell whether a server sends text only at the end.
Long recordings are committed in segments of up to about 110 seconds, usually at a pause,
so a server must accept several commits on one connection.
If a connection fails, the plugin never retries audio with another provider.

## Optional Parakeet server

Leave `PARAKEET_URL` unset to use Paseo's current dictation provider. To use
Parakeet, run the Paseo host with Node 24.24 or later. Set `PARAKEET_URL` to
the server's `wss://` origin. Set `PARAKEET_API_KEY_FILE` to the absolute path
of a private key file managed by the host's secret manager. The plugin reads
it at the start of each recording. If the path is unset, it uses
`PARAKEET_API_KEY` from the environment. Restart Paseo after changing
environment settings. Keep the key off the phone and tablet.

## License

[Apache License 2.0](LICENSE)
