# Live transcription for Paseo on iPhone and iPad

This experimental [Paseo plugin](https://paseo.sh/docs/plugins) shows the latest words above the recording controls in an existing chat. Paseo still records the audio and inserts the final text. The plugin reads intermediate transcripts and leaves the draft alone.

## Try it

In Settings → Plugins on your Paseo host, install `git:chrisbennight/paseo-live-transcription-ios`. Open a chat in the [iPhone or iPad app](https://apps.apple.com/us/app/paseo-remote-coding-agents/id6758887924) and tap Paseo’s microphone.

This prototype relies on undocumented behavior in Paseo 0.22.x. It has not been verified on an App Store build. If the app cannot expose the composer or your provider sends no intermediate text, you may see only the usual recording controls.

For [device testing](https://github.com/chrisbennight/paseo-live-transcription-ios/issues/1), speak for 30 seconds with the keyboard open. Note the app and daemon versions, time to first words and gaps between updates. Check that stopping inserts text once at the cursor and canceling leaves the draft intact.

## License

[Apache License 2.0](LICENSE)
