import { useEffect, useRef, useState } from "react";
import { connect } from "../webrtc/peerClient.js";
import { sanitizeDisplayName } from "../utils/displayName.js";
import ReactMarkdown from "react-markdown";

const SERVER_URL = import.meta.env.VITE_SERVER_URL || "http://localhost:4000";

const STATUS_INFO = {
  idle: { text: "Connecting to signaling server…", tone: "neutral" },
  "waiting-for-peer": { text: "Waiting for a peer to join…", tone: "neutral" },
  new: { text: "Establishing peer-to-peer connection…", tone: "neutral" },
  connecting: { text: "Establishing peer-to-peer connection…", tone: "neutral" },
  disconnected: { text: "Connection lost", tone: "bad" },
  failed: { text: "Connection failed", tone: "bad" },
  closed: { text: "Connection closed", tone: "bad" },
  "channel-closed": { text: "Data channel closed", tone: "bad" },
  "channel-error": { text: "Data channel error", tone: "bad" },
  "room-full": { text: "Room is full (max 4 peers)", tone: "bad" },
};

function namesList(peers) {
  return Object.values(peers).join(", ");
}

// "peer-joined" / "connected" get the room's peer names mixed in (there can
// be more than one now), so they can't live in the static lookup above.
function statusInfo(status, peers) {
  if (status && status.startsWith("error:")) return { text: status, tone: "bad" };
  if (status && status.startsWith("stalled:")) {
    const rest = status.slice("stalled:".length);
    const sep = rest.indexOf(":");
    const reason = sep === -1 ? rest : rest.slice(0, sep);
    const who = (sep === -1 ? "" : rest.slice(sep + 1)) || "a peer";
    const hint =
      reason === "no-turn-configured"
        ? "no TURN relay is configured — this happens behind strict corporate/university firewalls that STUN alone can't get through"
        : "the configured TURN relay couldn't find a route either";
    return { text: `Still connecting to ${who} after 10s — ${hint}.`, tone: "bad" };
  }
  const names = namesList(peers);
  switch (status) {
    case "peer-joined":
      return { text: `${names || "A peer"} joined — negotiating connection…`, tone: "neutral" };
    case "connected":
      return {
        text: names ? `Connected with ${names} — ready to transfer files` : "Connected — ready to transfer files",
        tone: "good",
      };
    default:
      return STATUS_INFO[status] || { text: status || "Connecting…", tone: "neutral" };
  }
}

// Statuses meaning no data channel is usable at all — any transfer in
// flight has been abandoned and its progress UI must not stay stuck showing
// stale percentages forever. One peer leaving a multi-peer room is *not*
// terminal on its own (others may still be connected) — peerClient.js
// already re-derives "connected" vs "waiting-for-peer" after any single
// peer-left, so that's handled per-peer in onPeerLeft below, not this set.
const TERMINAL_STATUSES = new Set([
  "disconnected",
  "failed",
  "closed",
  "channel-closed",
  "channel-error",
  "room-full",
]);

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export default function Room({ roomId, displayName, onLeave }) {
  const myName = sanitizeDisplayName(displayName);

  const [status, setStatus] = useState("idle");
  const [peers, setPeers] = useState({}); // peerId -> display name, for everyone currently in the room
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [sendProgress, setSendProgress] = useState(null);
  // Keyed by `${peerId}:${fileId}` so two peers sending concurrently (or one
  // peer's file overlapping briefly with a stale/abandoned prior one) each
  // get their own row instead of one shared "last update wins" indicator —
  // fileTransfer.js's per-peer-channel + per-file isolation is what makes
  // this safe to track this granularly in the first place.
  const [incomingTransfers, setIncomingTransfers] = useState({});
  const [transfers, setTransfers] = useState([]);
  const [messages, setMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const [aiDocs, setAiDocs] = useState({});
  const [aiBusy, setAiBusy] = useState({});
  const [aiQuestions, setAiQuestions] = useState({});
  const [view, setView] = useState("dashboard");
  const [profileOpen, setProfileOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [activeAiKey, setActiveAiKey] = useState(null);

  const clientRef = useRef(null);

  useEffect(() => {
    const client = connect({
      serverUrl: SERVER_URL,
      roomId,
      displayName: myName,
      onStatus: (s) => {
        setStatus(s);
        if (TERMINAL_STATUSES.has(s)) {
          setIncomingTransfers({});
          setSendProgress(null);
        }
      },
      onPeerName: (name, peerId) => setPeers((prev) => ({ ...prev, [peerId]: name || "Peer" })),
      onPeerJoined: (name, peerId) => {
        const joinedName = name || "Peer";
        setPeers((prev) => ({ ...prev, [peerId]: joinedName }));
        setMessages((prev) => [...prev, { from: "system", text: `${joinedName} joined the room`, time: Date.now() }]);
      },
      onPeerLeft: (name, peerId) => {
        const leftName = name || "A peer";
        setPeers((prev) => {
          const next = { ...prev };
          delete next[peerId];
          return next;
        });
        // Any file this specific peer was mid-sending us will never get a
        // file-end — clear only their row(s), leaving transfers from other,
        // still-connected peers untouched (each peer's receive state is
        // fully independent — see fileTransfer.js).
        setIncomingTransfers((prev) => {
          const next = {};
          for (const [key, entry] of Object.entries(prev)) {
            if (entry.peerId !== peerId) next[key] = entry;
          }
          return next;
        });
        setMessages((prev) => [...prev, { from: "system", text: `${leftName} left the room`, time: Date.now() }]);
      },
      // Each concurrent sender gets its own row, keyed by peer + file id —
      // see the incomingTransfers state comment above.
      onProgress: (p, peerId, fileId) => {
        const key = `${peerId}:${fileId}`;
        setIncomingTransfers((prev) => ({ ...prev, [key]: { peerId, fileId, progress: p } }));
      },
      onFileReceived: (blob, meta, peerId) => {
        const key = `${peerId}:${meta.fileId}`;
        setIncomingTransfers((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        setTransfers((prev) => [
          {
            direction: "received",
            name: meta.name,
            size: meta.size,
            sha256: meta.actualHash,
            integrityOk: meta.integrityOk,
            url: URL.createObjectURL(blob),
            blob,
            fromPeerId: peerId,
            time: Date.now(),
          },
          ...prev,
        ]);
      },
      // The sender gave up on this specific transfer (e.g. this peer's
      // connection was too backed up for too long) without disconnecting —
      // clear just that row instead of leaving it frozen at a stale
      // percentage with no explanation.
      onFileAborted: (peerId, _fileId, peerName) => {
        setIncomingTransfers((prev) => {
          const next = {};
          for (const [key, entry] of Object.entries(prev)) {
            if (entry.peerId !== peerId) next[key] = entry;
          }
          return next;
        });
        setMessages((prev) => [
          ...prev,
          { from: "system", text: `Transfer from ${peerName || "a peer"} was interrupted`, time: Date.now() },
        ]);
      },
      onText: (text, name) => {
        setMessages((prev) => [...prev, { from: "peer", name: name || "Anonymous Peer", text, time: Date.now() }]);
      },
    });
    clientRef.current = client;

    return () => {
      client.disconnect();
      clientRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  const shareUrl = `${window.location.origin}${window.location.pathname}?room=${roomId}`;
  const info = statusInfo(status, peers);
  const connected = status === "connected";
  const incomingList = Object.values(incomingTransfers);

  const handleFiles = (files) => {
    const incomingFiles = Array.from(files || []);
    if (incomingFiles.length) {
      // Keep the existing selection and avoid adding the same file twice.
      setSelectedFiles((prev) => {
        const known = new Set(prev.map((file) => `${file.name}:${file.size}:${file.lastModified}`));
        return [...prev, ...incomingFiles.filter((file) => {
          const key = `${file.name}:${file.size}:${file.lastModified}`;
          if (known.has(key)) return false;
          known.add(key);
          return true;
        })];
      });
      setError(null);
    }
  };

  const handleSend = async () => {
    if (selectedFiles.length === 0 || !clientRef.current) return;
    setError(null);
    try {
      // Send one file at a time. fileTransfer.js already serializes sends on
      // each RTCDataChannel, and this also keeps receiver-side file framing
      // unambiguous while allowing a batch to be selected in one action.
      for (const file of selectedFiles) {
        setSendProgress({ name: file.name, progress: 0 });
        const sha256 = await clientRef.current.sendFile(file, {
          onProgress: (progress) => setSendProgress({ name: file.name, progress }),
        });
        setTransfers((prev) => [
          {
            direction: "sent",
            name: file.name,
            size: file.size,
            sha256,
            time: Date.now(),
          },
          ...prev,
        ]);
        // Remove each completed file immediately so a failed batch can be
        // retried without re-sending files that already reached the peer.
        setSelectedFiles((prev) => prev.filter((item) => item !== file));
      }
      setSelectedFiles([]);
      const input = document.getElementById("file-input");
      if (input) input.value = "";
    } catch (err) {
      setError(err.message || "Failed to send file(s). Completed files have been removed; retry the remaining selection.");
    } finally {
      setSendProgress(null);
    }
  };

  const fileToBase64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(new Error("Could not read the received file."));
    reader.readAsDataURL(file);
  });

  const enableAiForTransfer = async (transfer) => {
    const approved = window.confirm(
      `AI analysis requires sending "${transfer.name}" to Google Gemini.\n\nThe file was transferred peer-to-peer. If you continue, its contents will be sent to Google's AI service through this server. Do you consent?`
    );
    if (!approved) return;
    const key = transfer.sha256 || transfer.name;
    setActiveAiKey(key);
    setView("ai");
    setAiBusy((prev) => ({ ...prev, [key]: true }));
    try {
      const mimeType = transfer.blob.type || (transfer.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream");
      const base64 = await fileToBase64(transfer.blob);
      const response = await fetch(`${SERVER_URL}/api/ai/analyze`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: transfer.name, mimeType, base64 }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "AI analysis failed.");
      setAiDocs((prev) => ({ ...prev, [key]: { docId: data.docId, summary: data.summary, chat: [] } }));
    } catch (err) {
      setError(err.message || "Could not analyze this file.");
    } finally {
      setAiBusy((prev) => ({ ...prev, [key]: false }));
    }
  };

  const askAi = async (transfer) => {
    const key = transfer.sha256 || transfer.name;
    const doc = aiDocs[key];
    const question = (aiQuestions[key] || "").trim();
    if (!doc || !question) return;
    setAiBusy((prev) => ({ ...prev, [key]: true }));
    setAiDocs((prev) => ({ ...prev, [key]: { ...prev[key], chat: [...prev[key].chat, { role: "user", text: question }] } }));
    setAiQuestions((prev) => ({ ...prev, [key]: "" }));
    try {
      const response = await fetch(`${SERVER_URL}/api/ai/chat`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ docId: doc.docId, message: question }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "AI chat failed.");
      setAiDocs((prev) => ({ ...prev, [key]: { ...prev[key], chat: [...prev[key].chat, { role: "assistant", text: data.answer }] } }));
    } catch (err) {
      setError(err.message || "Could not get an AI answer.");
    } finally {
      setAiBusy((prev) => ({ ...prev, [key]: false }));
    }
  };

  const handleSendText = (e) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text || !clientRef.current) return;
    try {
      clientRef.current.sendText(text);
      setMessages((prev) => [...prev, { from: "me", name: myName, text, time: Date.now() }]);
      setChatInput("");
    } catch (err) {
      setError(err.message || "Failed to send message");
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Couldn't copy link — copy it manually");
    }
  };

  const handleLeave = () => {
    if (clientRef.current) clientRef.current.disconnect();
    onLeave();
  };

  return (
    <div className={`room-app ${darkMode ? "theme-dark" : ""}`}><div className="page">
      <header className="room-topbar">
        <div className="room-brand"><span className="brand-mark">↗</span> peer<span>drop</span></div>
        <div className="room-top-actions">
          <button className="btn btn-small" onClick={handleCopyLink}>{copied ? "Copied!" : "Copy invite link"}</button>
          <div className="profile-wrap">
            <button className="profile-avatar" aria-label="Open profile menu" aria-expanded={profileOpen} onClick={() => setProfileOpen((open) => !open)}>
              {(myName.trim()[0] || "U").toUpperCase()}
            </button>
            {profileOpen && (
              <div className="profile-menu">
                <div className="profile-identity"><strong>{myName}</strong><span>Connected user</span></div>
                <button type="button" onClick={() => { setDarkMode(false); setProfileOpen(false); }}>Light Mode {!darkMode && <span>✓</span>}</button>
                <button type="button" onClick={() => { setDarkMode(true); setProfileOpen(false); }}>Dark Mode {darkMode && <span>✓</span>}</button>
                <button type="button" className="profile-leave" onClick={handleLeave}>Leave Room</button>
              </div>
            )}
          </div>
        </div>
      </header>
      <div className="room-subhead">
        <div><div className="room-label">ROOM</div><div className="room-code">{roomId}</div></div>
        <div className={`status-pill tone-${info.tone}`}><span className="status-dot" />{info.text}</div>
      </div>
      <nav className="room-tabs">
        <button className={view === "dashboard" ? "active" : ""} onClick={() => setView("dashboard")}>Dashboard</button>
        <button className={view === "chat" ? "active" : ""} onClick={() => setView("chat")}>Peer Chat</button>
      </nav>

      {error && <div className="banner banner-error">{error}</div>}

      {view === "dashboard" && <>
      <div className="card">
        <h2>Send a file</h2>
        <div
          className={`dropzone ${isDragging ? "dragging" : ""} ${!connected || sendProgress !== null ? "disabled" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            if (connected && sendProgress === null) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (connected && sendProgress === null) handleFiles(e.dataTransfer.files);
          }}
          onClick={() => connected && sendProgress === null && document.getElementById("file-input").click()}
        >
          <input
            id="file-input"
            type="file"
            multiple
            hidden
            disabled={!connected || sendProgress !== null}
            onChange={(e) => {
              handleFiles(e.target.files);
              e.target.value = "";
            }}
          />
          {selectedFiles.length > 0 ? (
            <div>
              <strong>{selectedFiles.length} file(s) selected</strong>
              <div className="muted">Click or drop more files to add them</div>
            </div>
          ) : (
            <div className="muted">
              {connected ? "Drop files here, or click to choose multiple files" : "Waiting for connection…"}
            </div>
          )}
        </div>

        {selectedFiles.length > 0 && (
          <div className="transfer-list">
            {selectedFiles.map((file, index) => (
              <div className="transfer-row" key={`${file.name}:${file.size}:${file.lastModified}:${index}`}>
                <div>
                  <strong>{file.name}</strong>
                  <div className="muted">{formatBytes(file.size)}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={sendProgress !== null}
                  onClick={() => setSelectedFiles((prev) => prev.filter((_, i) => i !== index))}
                >
                  Remove
                </button>
              </div>
            ))}
            <div className="muted">Total: {formatBytes(selectedFiles.reduce((sum, file) => sum + file.size, 0))}</div>
          </div>
        )}

        {sendProgress !== null && (
          <div className="progress-row">
            <span className="muted">Sending {sendProgress.name}</span>
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${Math.round(sendProgress.progress * 100)}%` }} />
            </div>
            <span className="muted">{Math.round(sendProgress.progress * 100)}%</span>
          </div>
        )}

        <button
          className="btn btn-primary"
          disabled={!connected || selectedFiles.length === 0 || sendProgress !== null}
          onClick={handleSend}
        >
          {sendProgress !== null ? "Sending…" : `Send ${selectedFiles.length || ""} File${selectedFiles.length === 1 ? "" : "s"}`}
        </button>
      </div>

      {incomingList.length > 0 && (
        <div className="card">
          <h2>Receiving…</h2>
          {incomingList.map((t) => (
            <div key={`${t.peerId}:${t.fileId}`} className="progress-row">
              <span className="muted">{peers[t.peerId] || "Peer"}:</span>
              <div className="progress-bar">
                <div className="progress-fill" style={{ width: `${Math.round(t.progress * 100)}%` }} />
              </div>
              <span className="muted">{Math.round(t.progress * 100)}%</span>
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <h2>Transfers</h2>
        {transfers.length === 0 ? (
          <p className="muted">No files sent or received yet.</p>
        ) : (
          <ul className="transfer-list">
            {transfers.map((t, i) => (
              <li key={i} className="transfer-item">
                <span className={`badge badge-${t.direction}`}>
                  {t.direction === "sent" ? "Sent" : "Received"}
                </span>
                <div className="transfer-info">
                  <div>
                    <strong>{t.name}</strong> <span className="muted">({formatBytes(t.size)})</span>
                    {t.direction === "received" && (
                      <span className="muted"> — from {peers[t.fromPeerId] || "Peer"}</span>
                    )}
                  </div>
                  <div className="muted transfer-hash">
                    sha256: {t.sha256 ? t.sha256.slice(0, 16) + "…" : "n/a"}
                    {t.direction === "received" && (
                      <span className={t.integrityOk ? "ok" : "bad"}>
                        {t.integrityOk ? " ✓ verified" : " ✗ integrity mismatch"}
                      </span>
                    )}
                  </div>
                </div>
                {t.direction === "received" && (
                  <div className="transfer-actions">
                    <a className="btn btn-small" href={t.url} download={t.name}>Download</a>
                    <button
                      className="btn btn-small btn-ai"
                      type="button"
                      disabled={!!aiBusy[t.sha256 || t.name]}
                      onClick={() => {
                        const key = t.sha256 || t.name;
                        if (aiDocs[key]) {
                          setActiveAiKey(key);
                          setView("ai");
                        } else {
                          enableAiForTransfer(t);
                        }
                      }}
                    >
                      {aiBusy[t.sha256 || t.name] ? "Analyzing…" : aiDocs[t.sha256 || t.name] ? "Open AI Assistant" : "Ask AI"}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      </>}

      {view === "chat" && (
        <section className="card standalone-chat">
          <div className="view-heading">
            <div><p className="section-kicker">LIVE ROOM</p><h2>Peer Chat</h2></div>
            <button className="btn btn-small" onClick={() => setView("dashboard")}>← Dashboard</button>
          </div>
          <div className="chat-log chat-log-page">
            {messages.length === 0 && <p className="muted">No messages yet. Say hello to your peer.</p>}
            {messages.map((m, i) =>
              m.from === "system" ? <div key={i} className="chat-system">{m.text}</div> : (
                <div key={i} className={`chat-msg chat-${m.from}`}>
                  <span className="chat-from" title={m.from === "me" ? `${m.name} (You)` : m.name}>{m.from === "me" ? `${m.name} (You)` : m.name}:</span>{" "}{m.text}
                </div>
              )
            )}
          </div>
          <form className="join-form chat-compose" onSubmit={handleSendText}>
            <input className="input" type="text" placeholder="Type a message" value={chatInput} onChange={(e) => setChatInput(e.target.value)} disabled={!connected} />
            <button className="btn btn-primary" type="submit" disabled={!connected || !chatInput.trim()}>Send</button>
          </form>
        </section>
      )}

      {view === "ai" && (() => {
        const transfer = transfers.find((item) => (item.sha256 || item.name) === activeAiKey);
        const ai = activeAiKey ? aiDocs[activeAiKey] : null;
        const busy = activeAiKey ? !!aiBusy[activeAiKey] : false;
        return (
          <section className="card ai-page">
            <div className="view-heading">
              <div><p className="section-kicker">DOCUMENT ASSISTANT</p><h2>AI Assistant</h2></div>
              <button className="btn btn-small" onClick={() => setView("dashboard")}>← Dashboard</button>
            </div>
            {transfer && <div className="ai-file-label">Working with <strong>{transfer.name}</strong></div>}
            {busy && !ai && <p className="muted">Gemini is analyzing your document…</p>}
            {ai && <>
              <div className="ai-summary-panel"><h3>Document summary</h3><div className="ai-markdown"><ReactMarkdown>{ai.summary || ""}</ReactMarkdown></div></div>
              <div className="ai-conversation">
                <h3>Ask questions about this file</h3>
                <div className="ai-conversation-log">
                  {ai.chat.length === 0 && <p className="muted">Ask anything about the received document. Gemini will use this document as context.</p>}
                  {ai.chat.map((item, index) => (
                    <div className={`ai-chat-message ${item.role === "user" ? "ai-user-message" : "ai-assistant-message"}`} key={index}>
                      <strong>{item.role === "user" ? "You" : "Gemini"}</strong>
                      <ReactMarkdown>{item.text || ""}</ReactMarkdown>
                    </div>
                  ))}
                </div>
                <form className="join-form ai-compose" onSubmit={(event) => { event.preventDefault(); if (transfer) askAi(transfer); }}>
                  <input className="input" value={activeAiKey ? (aiQuestions[activeAiKey] || "") : ""} onChange={(event) => setAiQuestions((prev) => ({ ...prev, [activeAiKey]: event.target.value }))} placeholder="Ask in Hindi, English or Hinglish…" disabled={busy || !transfer} />
                  <button className="btn btn-primary" type="submit" disabled={busy || !transfer || !(aiQuestions[activeAiKey] || "").trim()}>Ask Gemini</button>
                </form>
                {busy && <p className="muted">Gemini is thinking…</p>}
              </div>
            </>}
            {!ai && !busy && <p className="muted">Select “Ask AI” on a received file to start its document assistant.</p>}
          </section>
        );
      })()}

    </div></div>
  );
}
