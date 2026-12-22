# Voice input

Dictate into the composer instead of typing. The transcript lands in your draft
for review, and only sending the message sends anything to an agent. Dictation
also works in citation comments, diff and file annotations, pull request
comments, replies, and review summaries, and in the desktop app's browser
annotation editor.

On iPhone and Android, voice input transcribes on the device by default. To opt in
to a named environment on that phone, open **Settings → Voice → Transcribe on**. See
[Voice input on mobile](./composer.md#voice-input-on-mobile).

## Send a recording

Turn on **Settings → Voice → Raw audio** on this device to record a message for a model that accepts audio. Press **Send** while recording to stop and send in one step. To review the recording first, press **Stop**. You can remove it or keep typing. When you send, your text and recording go together in one message. The recording skips transcription and transcript cleanup. Once sent, it stays in the thread for playback.

Dictation is the default. It still applies to other editors and models that don’t advertise audio support. You can also attach an existing `.wav` or `.m4a` file.

- With a ChatGPT sharing connection, Codex uses dictation even when **Raw audio** is on. With a Codex CLI connection, you can send recordings to models that support audio.
- [Antigravity](./providers-antigravity.md#skills-and-attachments) supports WAV and other audio formats up to 20 MiB per file.
- [ACP Registry and local ACP agents](./providers-acp.md) that advertise audio prompts receive up to 10 MiB of WAV audio per message. If FFmpeg is available on the host, T3 Code can convert AAC recordings in M4A files to WAV within that limit. Other files remain available by path.

## Choose where audio goes

These destinations apply to dictation. With **Raw audio**, the recording can upload to the thread’s environment as soon as it’s attached. The agent receives it when you send the message.

To hide the microphone and disable the shortcut on this device, open **Settings → Voice**. On web and
desktop, set **Transcribe with** to **Off** and turn off **Raw audio** (if you leave **Raw audio** on,
you can still record for supported models). On mobile, turning off **Enable dictation** disables both
modes.

On web and desktop, you choose where transcription runs. When the app runs on the
computer you are using (the desktop app, or a browser on `localhost`), the first
microphone press picks that computer, downloads its speech model once, and keeps
your audio there. Anywhere else, dictation waits until you choose a destination: open
**Settings → Voice** and set **Transcribe with** to the environment that should
transcribe for you. On a new device, the microphone or dictation shortcut opens
that setting from the composer.
Microphone audio recorded on this device is sent to that environment over your
authenticated connection, transcribed there, and discarded. The choice is saved
on this device only, so every computer and browser you use asks for it once.
Set it back to **Off** at any time; a recording in progress is discarded.

If the chosen environment goes offline, voice input waits for it. T4 Code never
substitutes another environment.

In the desktop app on macOS 26 or later, you can instead choose **Apple Speech**
under **On this Mac**. Audio stays on the Mac and macOS transcribes it. The first
recording in a language can take longer while macOS downloads its speech model.
**Language** set to automatic uses your Mac's language. Silence filtering and
filler-word removal are not available; the dictionary applies only when transcript
cleanup is on.

For cloud dictation, choose **OpenAI**, **Grok Voice Transcribe**, or **ElevenLabs** via the environment
you want to use. If it needs a key, enter one and choose **Save and enable**.
You can also choose a [secret provider](secrets.md) instead of **Value** and enter a
reference. Unlock the vault on that environment before dictating. Anyone with
dictation access to the environment can use the key, but only this device opts in.
If a key is already saved, just confirm the provider. After
you stop, the environment forwards your recording and any vocabulary hints to
the selected provider, which bills its API account. No local model download or chat
subscription is needed. Switch back to **This device** on mobile or **Off** on
web and desktop to stop sharing. Removing the key stops that provider for everyone
on the environment.

**OpenRouter** works the same way but has no default model: pick one from its live
speech-to-text catalog when you enable it, or later under **Manage OpenRouter**.
The model choice is yours alone and needs no settings access, so anyone with
dictation access can pick a different model without touching the saved key.
OpenRouter chooses who runs the model. T4 Code requests zero data retention; your
OpenRouter account can also allow safety retention. If no endpoint qualifies,
dictation fails instead of switching models.
Vocabulary hints are not sent to OpenRouter; dictionary spellings are applied
after transcription. If OpenRouter stops listing your model, dictation stops
until you choose another.

**Custom endpoint** points the environment at your own OpenAI-compatible
transcription server instead of a hosted provider. Enter the server's base URL
(including the version path, for example `https://stt.example.com/v1`), a model
name, and an API key; audio is sent to the URL's `/audio/transcriptions` route.
Plain `http` is only accepted for localhost servers. The model, like the
OpenRouter model, is per device; the URL and key are shared by the environment.
Changing the URL stops dictation on every device until it chooses the custom
endpoint again under **Manage endpoint**.
T4 Code cannot verify what a custom endpoint retains, so only point it at servers you
trust.

When a client sends an M4A recording for local transcription, the host needs FFmpeg on its PATH to decode it. Cloud dictation can forward M4A without FFmpeg.

## Where settings live

**Settings → Voice** shows what most people change: **Transcribe with**, the model in
use (with a **Download** button if it isn't on disk yet), **Language**, **Your
dictionary**, **Clean up transcripts**, and **Raw audio** (off by default). Everything else is under **Advanced**:
Microphone, Recognition, Models, the project dictionary, and cleanup options.
Settings search opens **Advanced** for you.

## Set up a model

The **Model** line in **Settings → Voice** downloads the selected model. To pick
another, open **Advanced → Models**, download a model, and choose **Use model**. **Test model** lets you try it without sending a message.
If you use the composer microphone before a model is installed, it offers to download one.
The recommendation uses your Voice language, or your system’s preferred languages with **Auto-detect**.

If another app already downloaded one of these models, you don’t need a second copy.
**Download** first looks in Handy’s model folder and the Hugging Face cache on that
environment and uses a copy it finds there instead of downloading. For a copy anywhere
else, on web or desktop, paste the path of the model file or its folder under the model
list and choose **Use existing**. The path is on the environment
that transcribes, not on the device you are using. T4 Code checks that the file is exactly a
model from its list and then uses it in place. Removing the model in T4 Code leaves your file
alone; if the other app deletes it, download or link the model again. Files in another
format, such as Core ML, ONNX, or MLX builds of the same model, can’t be used.

Select the languages you dictate in to compare models that support all of them.
Accuracy shows how often the model got words or characters wrong in each
language; speed is the time to transcribe 30 seconds on a reference CPU or GPU,
matching the selected environment's transcription backend. Recommendations use
the same reference tier for every selected language. Choose **All languages** to
browse without a language preference. Filtering does not switch your model.

**Advanced → Recognition** controls GPU or CPU use and when an idle model is unloaded.
**Unload now** in **Advanced → Recognition** frees the loaded model from memory while the engine is idle. The model stays
downloaded and selected and loads again when you next transcribe. With hardware set to
**Auto**, a recording that fails on the GPU is retried once on that same
environment's CPU; a GPU you picked yourself reports the error instead. Nothing
is ever retried on another environment. Models marked **Live preview** show
text while you speak. On web and desktop, turn off **Advanced → Recognition → Streaming transcription**
to transcribe with the same model after stopping instead. This may help when live
transcription falls behind. The preference is saved on this device and only applies
to models that support native streaming. Other models can process long recordings in chunks at pauses
while you record; models with built-in long-form support transcribe when you stop.

## Dictate

Press the microphone in the composer, or `mod+shift+d` (`mod` is Command on
macOS and Ctrl elsewhere). While you record, the microphone becomes **Stop**:
press it or the shortcut again to put the transcript in your draft without
sending. `Esc` discards the recording and leaves your draft unchanged. Recordings last up to
five minutes. You can keep typing, paste text, or mention files in the composer
while you dictate. Cancelling dictation keeps your edits and discards the recording.
Text is inserted at the cursor or replaces the selection you had when recording
started. Changes that reach the draft meanwhile, such as a cited message, are kept;
the text then goes after your selection instead of replacing it.
A file or thread you paste or drop in meanwhile can be removed by focusing its
chip and pressing Backspace or Delete.

Pressing Send while dictating finishes the recording and sends the draft once
the transcript has been inserted. Cancelling also cancels that queued send. In
the other editors, Save, Comment, Reply, Submit review, or Attach works the
same way, and the shortcut targets the editor that has focus, or the composer
when none does. In the desktop browser's annotation editor, the microphone and
the shortcut work while the page has focus; the page you are annotating never
sees the recording, which runs in T4 Code itself.

**Dictation shortcut** under **Settings → Voice → Advanced** picks how the keybinding behaves:
**Auto** tap-toggles or records while held, **Hold** records only while the keys
are down, and **Toggle** always needs a second press. Change the chord itself in
[Keybindings settings](./keybindings.md).

## Improve recognition

- **Language** picks what you speak. **Auto** lets a multilingual model detect
  it. Models that translate offer **Translate to English**.
- **Dictionary** holds names and terms the model should get right. Add an alias
  under a term when transcription keeps producing a particular misspelling.
  Your dictionary is saved on this device. The name of the project you dictate
  in is sent along as a hint.
- **Project dictionary** is vocabulary saved with a project on its environment,
  so everyone who dictates in that project gets the same spellings. Pick the
  project at the top of Settings and open **Advanced → Dictionary** to edit it;
  with an environment selected, the
  entries apply to every project there. Project spellings win when they overlap
  your personal dictionary. Each recording carries up to 100 entries from the
  two combined.
- **Silence filtering** is on by default. Your chosen environment skips non-speech
  audio before transcription. Turn it off to keep those sections. Filtering happens
  after upload: it does not grant permission to send audio or reduce how much is sent.
- **Remove filler words** drops hesitation sounds from finished transcripts.

Language and these preferences travel with each recording to the chosen
environment; nothing else about the project is sent.

- **Advanced → Recognition**: Configure GPU/CPU (**Auto** falls back to CPU once on GPU error), idle unload timeout, and **Streaming transcription** (transcribes while you record so the text is ready sooner; turn it off if your machine falls behind).
- **Unload now** in **Advanced → Recognition** (on mobile, **Settings → Voice → Advanced → Model memory**) frees the loaded model from memory while the engine is idle. The model stays downloaded and selected. Hovering over or focusing the microphone, or returning to a mobile composer, can load it again before you record. Choose **Immediately** to skip automatic preloading.

## Clean up transcripts

**Transcript cleanup** is a separate choice and is off by default. When on, the
finished transcript and up to 1,024 characters each from before, inside, and
after your selection are sent to the cleanup model on the draft's environment,
which fixes punctuation, numbers, and spoken corrections such as "make it 42,
sorry, 24". Depending on the model, that can involve an external service. Audio is never
sent to it. Use the built-in instructions or write your own, press **Skip**
while cleanup runs to insert the raw transcript, and if cleanup fails the raw
transcript is inserted.

Cleanup uses the environment's text generation model unless you pick a
**Cleanup model** for that environment, for example a cheaper or faster one.
It can be a text generator instead of a coding agent; see
[text generation models](./text-generation.md).

If cleanup misses the way you correct yourself, set a **Correction cue**: the
word or phrase you say to flag a correction, such as "scratch that". Cleanup
applies the correction only where the context shows one and drops the cue, and
the model hears the cue as a dictionary hint.

## Test and troubleshoot

In **Settings → Voice → Advanced → Microphone** (on mobile, **Settings → Voice**),
voice input uses the first connected microphone in the **Microphone** list. A microphone joins the list below System default the first
time it is seen, so nothing changes until you move it up. If a preferred
microphone is unplugged, the next connected one is used.

**Test microphone** records from that microphone for up to ten seconds and
plays it back in your browser; the audio stays on this device and is never transcribed, so silent playback
points at the microphone. **Test model** on the selected model shows a transcript using the
same environment, language, and dictionary as the composer, but skips transcript
cleanup even when it is on, so you see what the model heard. Browser recording
needs HTTPS or localhost and microphone permission; for a remote server over
plain HTTP, use the desktop app.
