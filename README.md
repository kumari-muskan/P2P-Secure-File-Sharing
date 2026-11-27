# Secure Serverless File Sharing

A WebRTC and Socket.io based peer-to-peer file transfer utility. Files move directly
between browsers over an encrypted WebRTC Data Channel — the server only handles
signaling (room creation, SDP/ICE relay) and never sees file content.

## Team

- Muskan Kumari (EN23CS301641)
- Khyati Jain

## Tech Stack

- **Frontend:** React.js
- **Backend / Signaling:** Node.js, Express.js, Socket.io
- **Data Transfer:** WebRTC (RTCPeerConnection, RTCDataChannel)
- **Database:** MongoDB (session/room metadata only — never file content)
- **NAT Traversal:** STUN (Google public), TURN fallback (coturn, self-hosted or managed)
- **Auxiliary (optional):** Gemini API — metadata-only proxy endpoint for post-transfer insights

See [ARCHITECTURE.md](ARCHITECTURE.md) for the module breakdown and core design rules,
and [PROGRESS.md](PROGRESS.md) for the phase roadmap and current status.

## System Architecture

![System Architecture](docs/architecture.png)

## How to Run

### Server (Node/Express/Socket.io)

```bash
cd server
npm install
cp .env.example .env
npm run dev
```

Runs on `http://localhost:4000` by default.

### Client (React + Vite)

```bash
cd client
npm install
cp .env.example .env
npm run dev
```

Runs on `http://localhost:3000` (matches the server's default `CLIENT_URL` for CORS).
Open it in two browser tabs/windows — one creates a room, the other joins with the
same room code — to see a peer-to-peer transfer.

## Optional Gemini AI document assistant

The receiver can explicitly approve sending a received PDF, TXT, MD, CSV, PNG, JPG, or WEBP file to Google Gemini for a summary and follow-up questions. Actual P2P transfer remains independent. AI analysis currently accepts files up to 15 MB; this limit does not apply to P2P transfer.

1. Create a Gemini API key in Google AI Studio.
2. Copy `server/.env.example` to `server/.env`.
3. Set `GEMINI_API_KEY` in `server/.env`; keep this file private and never put the key in the frontend.
4. `CLIENT_URL` should match the Vite URL (default `http://localhost:3000`).
5. Restart the server.

AI document content is held in server memory for the chat session and is not written to MongoDB or disk by these AI routes. Restarting the server clears active AI document sessions. Gemini receives the document content only after the receiver confirms the consent prompt.
