# Live transcription for Paseo on iPhone and iPad

This experimental [Paseo plugin](https://paseo.sh/docs/plugins) puts live speech into the regular iPhone or iPad message box in an existing chat. Pause speaking to fix a typo or move the cursor. The microphone stays on. New words go at the cursor or replace the selected text.

## Try it

In Settings → Plugins on your Paseo host, install `git:chrisbennight/paseo-live-transcription-ios`. Open a chat in the [iPhone or iPad app](https://apps.apple.com/us/app/paseo-remote-coding-agents/id6758887924) and tap Paseo’s microphone.

Tap the red square to finish and review, or the arrow to finish and send. Cancel discards the current spoken insertion. Words you already edited or moved away from stay in the draft.

This relies on undocumented behavior in Paseo 0.22.x. It needs intermediate transcripts from your provider. After an edit it counts the words already heard, so a revision that splits or combines earlier words can repeat or skip a word. The inline version still needs [device testing](https://github.com/chrisbennight/paseo-live-transcription-ios/issues/1).

## License

[Apache License 2.0](LICENSE)
