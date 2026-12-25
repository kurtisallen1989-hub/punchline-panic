# Punchline Panic

A TV party game. The TV shows a QR code; players scan it, type a name and play in their phone browser. No accounts, no app.

- TV: open the site's address in the TV's browser (or `/tv` to force the big-screen view).
- Phones: scan the QR code, or open the same address and type the 4-letter code.
- The first phone to join runs the game (start, AI players, skip, play again).

Runs as one Cloudflare Worker with a Durable Object per room. AI-written prompts and AI players use Workers AI and fall back to a built-in list.

Local: `npm install && npm run dev`. Deploy: `npm run deploy`.
