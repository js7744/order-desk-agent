import { useEffect, useRef, useState } from "react";
import type { Channel, Customer } from "../src/shared/types";

interface Props {
  customers: Customer[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSend: (message: { channel: Channel; sender: string; body: string }) => void;
}

const STRANGER = "+91 00000 99999";

export const NewMessage = ({ customers, busy, error, onClose, onSend }: Props) => {
  const ref = useRef<HTMLDialogElement>(null);
  const [sender, setSender] = useState(customers[0]?.phone ?? STRANGER);
  const [body, setBody] = useState("");

  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="new-message">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSend({ channel: "whatsapp", sender, body });
        }}
      >
        <h2 id="new-message">New message</h2>
        <p>Write an order the way a real customer would. Don't use anyone's real details.</p>
        <label>
          From
          <select value={sender} onChange={(e) => setSender(e.target.value)}>
            {customers.map((c) => (
              <option key={c.id} value={c.phone}>
                {c.name}, {c.city}
              </option>
            ))}
            <option value={STRANGER}>A number that isn't on file</option>
          </select>
        </label>
        <label>
          Message
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={5}
            maxLength={4000}
            required
            placeholder="Need 200 m white poplin and 3 rolls denim by Friday"
          />
        </label>
        {error && <p role="alert" className="problem">{error}</p>}
        <div className="actions">
          <button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button className="main" disabled={busy || !body.trim()}>
            {busy ? "Reading…" : "Send message"}
          </button>
        </div>
      </form>
    </dialog>
  );
};
