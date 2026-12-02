// ⌘K command menu: one input, a filtered list, ↑↓/⌃n⌃p to move, ↵ to run, Esc to close.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { matches } from "./views";

export type Cmd = { id: string; group: string; label: string; icon?: ReactNode; hint?: string; run: () => void; searchOnly?: boolean };

export function CommandMenu({ commands, context, onClose }: { commands: Cmd[]; context?: string; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => commands.filter((c) => (q ? matches(`${c.group} ${c.label}`, q) : !c.searchOnly)).slice(0, 60), [commands, q]);
  useEffect(() => setI(0), [q]);
  useEffect(() => listRef.current?.querySelector(".cmd.on")?.scrollIntoView({ block: "nearest" }), [i]);

  const run = (c?: Cmd) => {
    if (!c) return;
    onClose();
    c.run();
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowDown" || (e.ctrlKey && e.key === "n") ? 1 : e.key === "ArrowUp" || (e.ctrlKey && e.key === "p") ? -1 : 0;
    if (step) {
      e.preventDefault();
      setI((x) => (x + step + shown.length) % Math.max(1, shown.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(shown[i]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  let lastGroup = "";
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label="Command menu" onMouseDown={(e) => e.stopPropagation()}>
        {context && <div className="ctx">{context}</div>}
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="Type a command or a company…" aria-label="Command" />
        <div className="cmds" ref={listRef} role="listbox">
          {shown.map((c, k) => {
            const head = c.group !== lastGroup ? (lastGroup = c.group) : null;
            return (
              <div key={c.id}>
                {head && <div className="cmd-group">{head}</div>}
                <div
                  className={`cmd ${k === i ? "on" : ""}`}
                  role="option"
                  aria-selected={k === i}
                  onMouseMove={() => k !== i && setI(k)}
                  onClick={() => run(c)}
                >
                  <span className="cmd-icon">{c.icon}</span>
                  <span className="cmd-label">{c.label}</span>
                  {c.hint && <kbd>{c.hint}</kbd>}
                </div>
              </div>
            );
          })}
          {!shown.length && <p className="cmd-empty">No command or job matches “{q}”.</p>}
        </div>
      </div>
    </div>
  );
}
