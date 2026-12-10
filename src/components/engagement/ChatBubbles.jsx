import { useEffect, useRef } from "react";

/**
 * A conversation: [{ mine, label, text }]. Scrolls the newest message into view.
 */
export default function ChatBubbles({ messages, label = "Conversation" }) {
  const end = useRef(null);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [messages.length]);
  return (
    <div className="engagement-chat" role="log" aria-label={label} aria-live="polite">
      {messages.map((m, i) => (
        <div key={i} className={`engagement-bubble ${m.mine ? "engagement-bubble--me" : "engagement-bubble--them"}`}>
          {m.label ? <small>{m.label}</small> : null}
          {m.text}
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}
