# TGES Staff Assistants

A private website where The Good Earth School staff sign in with Google and chat with four AI assistants:
Parent Messages, Newsletter, Behavior Documentation, and Philosophy and Curriculum.

**To set it up, follow [SETUP.md](SETUP.md).**

## How it keeps things private

- **Only active staff get in.** Every page load and every message is checked on the server against the Staff Access Sheet (columns Email, Name, Active). Someone set to "No" is locked out within a minute. If the Sheet can't be read, everyone is refused rather than let in.
- **Documents never leave the server.** Each assistant's Instructions document and reference documents are read from its Drive folder by the app's robot account. The browser only ever receives the assistant's reply: no file names, links, IDs or document text.
- **The assistants won't recite their sources.** A fixed rule above each assistant's Instructions tells it never to quote, list, name or reveal them. Documents are given to the AI numbered, not named.
- **A second check on every reply.** Before a reply is shown, it's compared with the documents. If it copies 25 or more words in a row, or names a document, it's replaced with a polite refusal and logged. (This word-for-word check covers Google Docs, Sheets, Slides, Word and text files. For PDFs it relies on the assistant's rule.)
- **Conversations aren't saved.** They're kept in memory for up to 3 hours so follow-up questions work, then forgotten. Each conversation can only be continued by the person who started it.

## For developers

- Node.js 22, Express, no build step. Entry point: `src/server.js`.
- `npm test` runs offline tests with fake Google and AI services.
- Settings are environment variables. See `.env.example`.
- Runs on Google Cloud Run with a single instance (conversations and rate limits are in memory).
