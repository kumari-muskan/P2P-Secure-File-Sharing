import { useMemo, useState } from "react";
import { MAX_NAME_LENGTH } from "../utils/displayName.js";

function randomRoomCode() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

export default function Home({ onEnterRoom, initialCode }) {
  const [name, setName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [copied, setCopied] = useState(false);
  const activeCode = initialCode || inviteCode;
  const inviteLink = useMemo(() => {
    if (!activeCode) return "";
    const url = new URL(window.location.pathname, window.location.origin);
    url.searchParams.set("room", activeCode);
    return url.toString();
  }, [activeCode]);

  const generateInvite = () => {
    setInviteCode(randomRoomCode());
    setCopied(false);
  };

  const copyInviteLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
    } catch {
      window.prompt("Copy this sharing link:", inviteLink);
    }
  };

  return (
    <main className="home-shell">
      <nav className="topbar">
        <a className="brand" href="#home" aria-label="PeerDrop home">
          <span className="brand-mark">↗</span>
          <span>peer<span className="brand-accent">drop</span></span>
        </a>
        <div className="topbar-note"><span className="live-dot" /> Private by design</div>
      </nav>

      <section className="home-hero" id="home">
        <div className="eyebrow"><span className="eyebrow-icon">✦</span> SIMPLE. PRIVATE. DIRECT.</div>
        <h1>Send files.<br /><span>Not your data.</span></h1>
        <p className="hero-copy">Share files directly between browsers with peer-to-peer technology. No complicated setup, just connect and send.</p>
        <div className="trust-row">
          <span><i>✓</i> Peer-to-peer transfer</span>
          <span><i>✓</i> No file hosting</span>
          <span><i>✓</i> Encrypted connection</span>
        </div>
        {initialCode && (
          <div className="invite-banner">You’ve been invited to a sharing session. Enter your name, then join using the link you opened.</div>
        )}
      </section>

      <section className="setup-panel" aria-label="Start sharing">
        <div className="panel-heading">
          <div>
            <p className="section-kicker">LET’S GET YOU CONNECTED</p>
            <h2>Ready to share?</h2>
          </div>
          <div className="step-label"><span>01</span> Your details</div>
        </div>

        <label className="field-label" htmlFor="display-name">Your display name</label>
        <div className="name-field-wrap">
          <span className="field-icon" aria-hidden="true">☺</span>
          <input
            id="display-name"
            className="input name-input"
            type="text"
            placeholder="What should others call you?"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={MAX_NAME_LENGTH}
          />
          <span className="field-count">{name.length}/{MAX_NAME_LENGTH}</span>
        </div>
        <p className="field-help">This name is visible to people in your room.</p>

        <div className="invite-workspace">
          {!initialCode && !inviteCode ? (
            <article className="action-card create-card invite-create-card">
              <div className="action-topline"><span className="action-icon purple-icon">↗</span><span className="action-tag">QUICK & PRIVATE</span></div>
              <h3>Generate a sharing link</h3>
              <p>Create a unique invite link and QR code. Send either one to the person you want to share files with.</p>
              <button className="btn btn-primary" type="button" onClick={generateInvite}>Generate link & QR <span aria-hidden="true">↗</span></button>
            </article>
          ) : (
            <article className="action-card invite-result-card">
              <div className="action-topline"><span className="action-icon green-icon">✓</span><span className="action-tag">INVITE READY</span></div>
              <div className="invite-result-layout">
                <div className="invite-qr-wrap">
                  <img
                    className="invite-qr"
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(inviteLink)}`}
                    alt="QR code for the file-sharing invitation"
                  />
                  <span className="qr-caption">Scan to open the invite</span>
                </div>
                <div className="invite-details">
                  <h3>{initialCode ? "You’re invited to share" : "Your sharing link is ready"}</h3>
                  <p>{initialCode ? "Your friend shared this invite with you. Join the session to connect." : "Share this link or QR code with your receiver. They can open it and join your session."}</p>
                  <label className="field-label" htmlFor="share-link">Sharing link</label>
                  <input id="share-link" className="input share-link-input" readOnly value={inviteLink} onFocus={(e) => e.target.select()} />
                  {!initialCode && <div className="invite-buttons">
                    <button className="btn btn-primary" type="button" onClick={copyInviteLink}>{copied ? "Link copied ✓" : "Copy invite link"}</button>
                    <button className="btn btn-join" type="button" onClick={() => onEnterRoom(activeCode, name)}>Open sharing room <span aria-hidden="true">→</span></button>
                  </div>}
                  {initialCode && <button className="btn btn-primary" type="button" onClick={() => onEnterRoom(initialCode, name)}>Join sharing session <span aria-hidden="true">→</span></button>}
                  {!initialCode && <button className="text-button" type="button" onClick={generateInvite}>Generate a new link</button>}
                </div>
              </div>
              <p className="invite-note">For a friend to connect, this app must be deployed or reachable on your network. A localhost link only works on your own computer.</p>
            </article>
          )}
        </div>
      </section>

      <section className="how-section">
        <div className="how-heading"><p className="section-kicker">THREE SIMPLE STEPS</p><h2>Sharing, made easy.</h2></div>
        <div className="steps-grid">
          <div className="step-item"><span className="step-number">1</span><div><h4>Share a link or QR</h4><p>Send an invite link or let your peer scan the QR code.</p></div></div>
          <div className="step-item"><span className="step-number">2</span><div><h4>Connect securely</h4><p>Your browsers negotiate a peer connection.</p></div></div>
          <div className="step-item"><span className="step-number">3</span><div><h4>Send directly</h4><p>Transfer files through the data channel.</p></div></div>
        </div>
      </section>

      <footer className="home-footer"><span className="footer-brand">peer<span>drop</span></span><span>Built for simple, direct sharing.</span><span className="footer-lock">⌑ Your files aren’t hosted here</span></footer>
    </main>
  );
}
