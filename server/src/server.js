require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });
const express = require("express");
const http = require("http");
const cors = require("cors");
const { Server } = require("socket.io");
const { registerSignalingHandlers } = require("./signaling");
const { getStats } = require("./roomManager");
const { connectToDatabase } = require("./db");

const PORT = process.env.PORT || 4000;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const aiDocuments = new Map();
const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:3000";

// Not awaited: the signaling server must start and accept connections
// immediately regardless of whether MongoDB is configured, reachable, or
// slow to respond — metrics persistence is a strictly additive feature.
connectToDatabase();

const app = express();
app.use(cors({ origin: CLIENT_URL }));
app.use(express.json({ limit: "22mb" }));

// Receiver-initiated AI document analysis. File content is sent to Gemini
// only after the receiver confirms consent in the frontend.
app.post("/api/ai/analyze", async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: "Gemini is not configured. Add GEMINI_API_KEY to server/.env." });
    const { fileName, mimeType, base64 } = req.body || {};
    if (!fileName || !mimeType || !base64) return res.status(400).json({ error: "fileName, mimeType and base64 are required." });
    const allowed = /^(application\/pdf|text\/(plain|markdown|csv)|image\/(png|jpeg|webp))$/i.test(mimeType);
    if (!allowed) return res.status(415).json({ error: "Supported formats: PDF, TXT, MD, CSV, PNG, JPG and WEBP." });
    const bytes = Buffer.from(base64, "base64");
    if (!bytes.length || bytes.length > 15 * 1024 * 1024) return res.status(413).json({ error: "AI analysis supports files up to 15 MB. P2P file transfer is not affected." });
    const docId = require("crypto").randomUUID();
    const documentPart = mimeType.startsWith("text/")
      ? { text: `Document name: ${fileName}\n\n${bytes.toString("utf8")}` }
      : { inlineData: { mimeType, data: bytes.toString("base64") } };
    const instruction = `You are a helpful document assistant. Read the supplied document and provide a clear, accurate summary. Do not invent information. If the document is unclear or unreadable, say so. The user may ask in Hindi, English, or Hinglish; answer in the same language and style as the user's latest message. For this initial response, provide a concise summary, key points, and important dates/names/numbers found. Document: ${fileName}`;
    const result = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [documentPart, { text: instruction }] }] })
    });
    const data = await result.json();
    if (!result.ok) return res.status(result.status).json({ error: data.error?.message || "Gemini request failed." });
    const summary = (data.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("\n").trim();
    if (!summary) return res.status(502).json({ error: "Gemini returned an empty response." });
    aiDocuments.set(docId, { fileName, history: [{ role: "user", parts: [documentPart, { text: instruction }] }, { role: "model", parts: [{ text: summary }] }] });
    if (aiDocuments.size > 30) aiDocuments.delete(aiDocuments.keys().next().value);
    res.json({ docId, summary, model: GEMINI_MODEL });
  } catch (error) {
    console.error("AI analysis error:", error.message);
    res.status(500).json({ error: "Could not analyze this document. Please try again." });
  }
});

app.post("/api/ai/chat", async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: "Gemini is not configured on the server." });
    const { docId, message } = req.body || {};
    const document = aiDocuments.get(docId);
    if (!document) return res.status(404).json({ error: "This AI document session expired. Please approve the file for AI analysis again." });
    if (typeof message !== "string" || !message.trim() || message.length > 4000) return res.status(400).json({ error: "Enter a question (maximum 4000 characters)." });
    const contents = [
  ...document.history,
  {
    role: "user",
    parts: [{ text: message.trim() }]
  }
];

const result = await fetch(
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`,
  {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{
          text: `You are an AI document assistant.
Use the uploaded document as your primary source.
Answer accurately and do not invent information.
If information is unavailable, clearly say so.
Reply in the same language as the question: Hindi, English or Hinglish.
Use simple language and concise explanations.
Use headings and bullet points only when needed.
Format answers using proper Markdown.
Never show raw Markdown symbols.
For follow-up questions, use previous conversation context.
Keep answers relevant to the document.`
        }]
      },
      contents,
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 2048
      }
    })
  }
);
    const data = await result.json();
    if (!result.ok) return res.status(result.status).json({ error: data.error?.message || "Gemini request failed." });
    const answer = (data.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("\n").trim();
    if (!answer) return res.status(502).json({ error: "Gemini returned an empty response." });
    document.history.push({ role: "user", parts: [{ text: message.trim() }] }, { role: "model", parts: [{ text: answer }] });
    res.json({ answer });
  } catch (error) {
    console.error("AI chat error:", error.message);
    res.status(500).json({ error: "Could not get an AI response. Please try again." });
  }
});


app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: CLIENT_URL },
});

io.on("connection", (socket) => {
  registerSignalingHandlers(socket);
});

// Debug/metrics endpoint — never exposes room IDs or signaling payloads, just
// counts and process memory, for load-testing and ops visibility.
app.get("/debug/stats", (req, res) => {
  res.json({
    ...getStats(),
    connectedSockets: io.engine.clientsCount,
    memoryUsage: process.memoryUsage(),
    uptime: process.uptime(),
  });
});

server.listen(PORT, () => {
  console.log(`Signaling server listening on port ${PORT}`);
});
