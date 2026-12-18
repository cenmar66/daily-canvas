"use client";

import { ArrowUpRight, ChevronRight, Clock, GripVertical, Link2, MoreHorizontal, Repeat, Star, Undo2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { formatShort, formatTime } from "@/lib/canvas/dates";
import { haptic, penScratch } from "@/lib/canvas/feedback";
import { carryCount } from "@/lib/canvas/planning";
import type { ISODate, Task, TaskSection } from "@/lib/canvas/types";
import { TASK_SECTION_TITLES } from "@/lib/canvas/sections";
import { MicButton } from "./dictation";
import { ToAppointmentSheet } from "./to-appointment";
import { useCanvas } from "./provider";

export function Checkbox({ checked, onToggle, label }: { checked: boolean; onToggle: () => void; label: string }) {
  const [just, setJust] = useState(false);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      className="dc-check-hit"
      onClick={(e) => {
        e.stopPropagation();
        setJust(true);
        setTimeout(() => setJust(false), 350);
        onToggle();
      }}
    >
      <span className="dc-check" data-checked={checked} data-just={just}>
        <svg viewBox="0 0 24 24" aria-hidden>
          {/* A slightly uneven, hand-drawn tick */}
          <path d="M5.2 12.6c1.3 1.1 2.6 2.5 3.7 4.1 2.2-4.1 5.4-7.6 9.6-10.3" />
        </svg>
      </span>
    </button>
  );
}

/** Completion with feedback + undo, shared by every checklist in the planner. */
export function useCompleteTask() {
  const { planner, prefs, toast, date } = useCanvas();
  return (task: Task) => {
    const finishing = task.status !== "done";
    if (finishing) {
      if (prefs.sound) penScratch();
      haptic();
    }
    planner.toggleComplete(task, date);
    if (finishing) {
      toast(`Checked off “${task.title.slice(0, 40)}”`, {
        label: "Undo",
        run: () => {
          const cur = planner.store.get("canvas_tasks", task.id);
          if (cur && cur.status === "done") planner.toggleComplete(cur, date);
        },
      });
    }
  };
}

export function TaskList({
  section,
  date,
  minSlots = 0,
  placeholder = "Add a task…",
  showMeta = true,
  hideDone = false,
}: {
  section: TaskSection;
  date: ISODate;
  minSlots?: number;
  placeholder?: string;
  showMeta?: boolean;
  hideDone?: boolean;
}) {
  const { planner, rev, today, toast } = useCanvas();
  const [toAppt, setToAppt] = useState<Task | null>(null);
  const items = useMemo(() => planner.tasksFor(date, section), [planner, date, section, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const placements = useMemo(() => planner.store.all("canvas_task_placements"), [planner, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = hideDone ? items.filter((i) => i.task.status !== "done") : items;
  const [dragId, setDragId] = useState<string | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Moves are anchored to the task they land above (null = the end), never to a position
  // number: with "hide finished" on, positions on screen and in the list differ.
  const placeBefore = (id: string, beforeId: string | null) => {
    const t = planner.store.get("canvas_tasks", id);
    if (t && beforeId !== id) planner.moveTaskTo(t, date, section, beforeId);
  };
  /** Alt+Arrow: swap with the visible neighbour above or below. */
  const keyMove = (idx: number, dir: -1 | 1) => {
    const id = shown[idx]?.task.id;
    if (!id || !shown[idx + dir]) return;
    placeBefore(id, dir === -1 ? shown[idx - 1].task.id : (shown[idx + 2]?.task.id ?? nextAfter(shown[idx + 1].task.id)));
  };
  /** The task after `id` in the full list (hidden ones included), or null at the end. */
  const nextAfter = (id: string) => {
    const i = items.findIndex((x) => x.task.id === id);
    return items[i + 1]?.task.id ?? null;
  };

  // Pointer-based drag (works with mouse, touch and Pencil; HTML5 DnD doesn't on iOS).
  // Drop within this list to reorder, on another task section (same day) to move it
  // there, or on Appointments to turn it into an appointment.
  const startDrag = (e: React.PointerEvent, idx: number, id: string) => {
    e.preventDefault();
    beginDrag(e.currentTarget as HTMLElement, e.pointerId, e.clientX, e.clientY, idx, id);
  };

  // Mouse and Pencil can drag the whole row: a press that moves a few pixels becomes a
  // drag, a press that doesn't stays a click (edit, tick, details). Touch keeps the
  // handle so scrolling the page isn't hijacked.
  const rowPointerDown = (e: React.PointerEvent, idx: number, id: string) => {
    if (e.pointerType === "touch" || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("input, textarea, a, [role=checkbox], [role=button], button:not([data-drag-ok])")) return;
    const el = e.currentTarget as HTMLElement;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const pointerId = e.pointerId;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId || Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      stop();
      window.getSelection()?.removeAllRanges();
      // The press ends as a drag, not a click on whatever is under it.
      const swallow = (c: MouseEvent) => {
        c.stopPropagation();
        c.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      el.addEventListener("pointerup", () => setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 50), { once: true });
      beginDrag(el, pointerId, ev.clientX, ev.clientY, idx, id);
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const beginDrag = (el: HTMLElement, pointerId: number, x0: number, y0: number, idx: number, id: string) => {
    try {
      el.setPointerCapture(pointerId);
    } catch {
      /* synthetic pointers can't be captured */
    }
    const task = items.find((i) => i.task.id === id)?.task;
    if (!task) return;
    setDragId(id);

    const ghost = document.createElement("div");
    ghost.className = "dc-drag-ghost";
    ghost.textContent = task.title;
    (el.closest(".dc-root") ?? document.body).appendChild(ghost);
    document.documentElement.classList.add("dc-dragging");
    const follow = (x: number, y: number) => (ghost.style.transform = `translate(${x + 14}px, ${y + 10}px)`);
    follow(x0, y0);

    let over: number | null = null; // reorder target in this list
    let target: { card: HTMLElement; kind: "appointments" | TaskSection; beforeId: string | null } | null = null;
    const highlight = (card: HTMLElement | null) => {
      if (target?.card === card) return;
      target?.card.classList.remove("dc-drop-target");
      card?.classList.add("dc-drop-target");
    };
    // Where in a list the pointer is: the visible row index (for the line drawn), and the
    // task the drop lands above (null = the end).
    const spotIn = (list: Element, y: number) => {
      const rs = Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-task-row]"));
      const i = rs.findIndex((r) => {
        const b = r.getBoundingClientRect();
        return y < b.top + b.height / 2;
      });
      return i === -1 ? { index: rs.length, beforeId: null } : { index: i, beforeId: rs[i].dataset.taskId ?? null };
    };
    let overBefore: string | null = null;

    const onMove = (ev: PointerEvent) => {
      follow(ev.clientX, ev.clientY);
      if (ev.clientY < 60) window.scrollBy(0, -14);
      else if (ev.clientY > window.innerHeight - 60) window.scrollBy(0, 14);
      const card = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>(".dc-card") ?? null;
      const list = card?.querySelector<HTMLElement>("ul[data-drop-zone]") ?? null;
      if (card && list && list === listRef.current) {
        highlight(null);
        target = null;
        const spot = spotIn(list, ev.clientY);
        over = spot.index;
        overBefore = spot.beforeId;
      } else if (card?.id === "section-appointments" && card.querySelector<HTMLElement>("[data-appt-date]")?.dataset.apptDate === date) {
        highlight(card);
        target = { card, kind: "appointments", beforeId: null };
        over = null;
      } else if (card && list && list.dataset.date === date) {
        highlight(card);
        target = { card, kind: list.dataset.dropZone as TaskSection, beforeId: spotIn(list, ev.clientY).beforeId };
        over = null;
      } else {
        highlight(null);
        target = null;
        over = null;
      }
      setOverIdx(over);
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      ghost.remove();
      document.documentElement.classList.remove("dc-dragging");
      const dropped = target;
      highlight(null);
      setOverIdx(null);
      setDragId(null);
      if (dropped?.kind === "appointments") setToAppt(task);
      else if (dropped) {
        const backBefore = nextAfter(task.id); // where it was, for Undo
        planner.moveTaskTo(task, date, dropped.kind, dropped.beforeId);
        toast(`Moved to ${TASK_SECTION_TITLES[dropped.kind]}`, {
          label: "Undo",
          run: () => {
            const now = planner.store.get("canvas_tasks", task.id);
            if (now) planner.moveTaskTo(now, date, section, backBefore);
          },
        });
      } else if (over !== null && over !== idx && over !== idx + 1) placeBefore(task.id, overBefore);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  const empty = Math.max(0, minSlots - shown.length - 1);
  const isPast = date < today;

  return (
    <ul ref={listRef} className="dc-ruled" aria-label={`${section} tasks`} data-drop-zone={section} data-date={date}>
      {shown.map((it, idx) => (
        <TaskRow
          key={it.task.id}
          task={it.task}
          date={date}
          carried={carryCount(it.task.id, placements)}
          showMeta={showMeta}
          dragging={dragId === it.task.id}
          dropAbove={overIdx === idx && dragId !== null}
          onDragHandle={(e) => startDrag(e, idx, it.task.id)}
          onRowPointerDown={(e) => rowPointerDown(e, idx, it.task.id)}
          onKeyMove={(dir) => keyMove(idx, dir as -1 | 1)}
        />
      ))}
      {overIdx === shown.length && dragId && <li aria-hidden className="dc-drag-over" style={{ minHeight: 2 }} />}
      <AddLine section={section} date={date} placeholder={isPast ? "Add to this past day…" : placeholder} />
      {Array.from({ length: empty }).map((_, i) => (
        <li key={`slot-${i}`} aria-hidden />
      ))}
      {toAppt && <ToAppointmentSheet task={toAppt} date={date} onClose={() => setToAppt(null)} />}
    </ul>
  );
}

function TaskRow({
  task,
  date,
  carried,
  showMeta,
  dragging,
  dropAbove,
  onDragHandle,
  onRowPointerDown,
  onKeyMove,
  depth = 0,
}: {
  task: Task;
  date: ISODate;
  carried: number;
  showMeta: boolean;
  dragging?: boolean;
  dropAbove?: boolean;
  onDragHandle?: (e: React.PointerEvent) => void;
  onRowPointerDown?: (e: React.PointerEvent) => void;
  onKeyMove?: (dir: -1 | 1) => void;
  depth?: number;
}) {
  const { planner, rev, today, store, setOpenTask } = useCanvas();
  const complete = useCompleteTask();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.title);
  const [open, setOpen] = useState(false);
  const subs = useMemo(() => planner.subtasks(task.id), [planner, task.id, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const linked = useMemo(() => store.all("canvas_task_links").some((l) => l.task_id === task.id && l.state !== "broken"), [store, task.id, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = task.status === "done";
  const overdue = task.due_date && task.due_date < date && !done;

  const save = () => {
    setEditing(false);
    const t = draft.trim();
    if (t && t !== task.title) planner.updateTask(task.id, { title: t });
    else setDraft(task.title);
  };

  return (
    <li
      data-task-row
      data-task-id={task.id}
      className={`group ${done ? "dc-done" : ""} ${dropAbove ? "dc-drag-over" : ""}`}
      style={{ opacity: dragging ? 0.45 : 1, paddingLeft: depth ? "1.6rem" : undefined }}
      onKeyDown={(e) => {
        if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && onKeyMove) {
          e.preventDefault();
          onKeyMove(e.key === "ArrowUp" ? -1 : 1);
        }
      }}
    >
      <div className="flex min-h-[var(--dc-row)] items-center gap-2 pl-3 pr-1" onPointerDown={onRowPointerDown}>
        <Checkbox checked={done} onToggle={() => complete(task)} label={`${done ? "Mark not done" : "Mark done"}: ${task.title}`} />
        <div className="min-w-0 flex-1 py-1">
          {editing ? (
            <input
              autoFocus
              className="dc-input text-[0.9rem]"
              value={draft}
              aria-label="Task title"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={save}
              onKeyDown={(e) => {
                if (e.key === "Enter") save();
                if (e.key === "Escape") {
                  setDraft(task.title);
                  setEditing(false);
                }
              }}
            />
          ) : (
            <button data-drag-ok className="block w-full text-left text-[0.9rem] leading-snug" onClick={() => (setDraft(task.title), setEditing(true))} aria-label={`Edit ${task.title}`}>
              <span className="dc-strike">{task.title || <span style={{ color: "var(--dc-faint)" }}>Untitled</span>}</span>
              {task.quantity && <span className="ml-1.5 text-xs" style={{ color: "var(--dc-muted)" }}>× {task.quantity}</span>}
            </button>
          )}
          {showMeta && (
            <Meta task={task} carried={carried} overdue={!!overdue} linked={linked} subs={subs.length} subsDone={subs.filter((s) => s.status === "done").length} open={open} setOpen={setOpen} />
          )}
        </div>
        {task.priority >= 3 && <Star size={14} className="shrink-0" fill="#d9a836" color="#d9a836" aria-label="High priority" />}
        <button className="dc-icon-btn sm dc-noprint opacity-60 group-hover:opacity-100 focus:opacity-100" aria-label={`Details for ${task.title}`} onClick={() => setOpenTask({ id: task.id, date })}>
          <MoreHorizontal size={15} />
        </button>
        {onDragHandle && (
          <span
            role="button"
            tabIndex={-1}
            aria-label="Drag to reorder or move to another section (or Alt+Arrow keys)"
            title="Drag to reorder, or onto another section"
            className="dc-noprint hidden cursor-grab touch-none items-center px-0.5 opacity-25 group-hover:opacity-60 sm:flex [@media(hover:none)]:opacity-40"
            onPointerDown={onDragHandle}
          >
            <GripVertical size={14} />
          </span>
        )}
      </div>
      {open && subs.length > 0 && (
        <ul className="pb-1">
          {subs.map((s) => (
            <TaskRow key={s.id} task={s} date={date} carried={0} showMeta={false} depth={1} />
          ))}
        </ul>
      )}
      {date < today && done && task.completed_on && task.completed_on !== date && (
        <span className="sr-only">Completed on {task.completed_on}</span>
      )}
    </li>
  );
}

function Meta({
  task,
  carried,
  overdue,
  linked,
  subs,
  subsDone,
  open,
  setOpen,
}: {
  task: Task;
  carried: number;
  overdue: boolean;
  linked: boolean;
  subs: number;
  subsDone: number;
  open: boolean;
  setOpen: (v: boolean) => void;
}) {
  const bits: React.ReactNode[] = [];
  if (task.scheduled_time)
    bits.push(
      <span key="t" className="dc-chip">
        <Clock size={10} /> {formatTime(task.scheduled_time)}
      </span>,
    );
  if (task.contact_name || task.contact_info)
    bits.push(
      <span key="c" className="dc-chip">
        {[task.contact_name, task.contact_info].filter(Boolean).join(" · ")}
      </span>,
    );
  if (task.label) bits.push(<span key="l" className="dc-chip">{task.label}</span>);
  if (task.due_date)
    bits.push(
      <span key="d" className="dc-chip" style={overdue ? { color: "#a3392f", borderColor: "#e3b2aa" } : undefined}>
        Due {formatShort(task.due_date)}
      </span>,
    );
  if (task.follow_up_date) bits.push(<span key="f" className="dc-chip">Follow up {formatShort(task.follow_up_date)}</span>);
  if (task.estimate_min) bits.push(<span key="e" className="dc-chip">{task.estimate_min} min</span>);
  if (carried > 0)
    bits.push(
      <span key="r" className="dc-chip" title={`Carried forward ${carried} time${carried > 1 ? "s" : ""}`}>
        <ArrowUpRight size={10} /> {carried > 1 ? `${carried}×` : "carried"}
      </span>,
    );
  if (task.recurrence_id)
    bits.push(
      <span key="rep" className="dc-chip" title="Repeats">
        <Repeat size={10} />
      </span>,
    );
  if (linked)
    bits.push(
      <span key="g" className="dc-chip" title="Linked to Google Tasks">
        <Link2 size={10} /> Tasks
      </span>,
    );
  if (subs)
    bits.push(
      <button key="s" className="dc-chip" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight size={10} style={{ transform: open ? "rotate(90deg)" : "none" }} /> {subsDone}/{subs} steps
      </button>,
    );
  if (task.notes) bits.push(<span key="n" className="truncate text-[0.72rem]" style={{ color: "var(--dc-faint)", maxWidth: "12rem" }}>{task.notes.split("\n")[0]}</span>);
  if (!bits.length) return null;
  return <div className="mt-0.5 flex flex-wrap items-center gap-1">{bits}</div>;
}

export function AddLine({ section, date, placeholder }: { section: TaskSection; date: ISODate; placeholder: string }) {
  const { planner } = useCanvas();
  const [v, setV] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  const add = () => {
    const t = v.trim();
    if (!t) return;
    const extra: Partial<Task> = {};
    if (section === "shopping") {
      const q = t.match(/^(\d+)\s*[x×]?\s+(.+)$/i);
      if (q) {
        extra.quantity = q[1];
        planner.addTask(date, section, q[2], extra);
        setV("");
        return;
      }
    }
    planner.addTask(date, section, t, extra);
    setV("");
    ref.current?.focus();
  };
  return (
    <li className="dc-noprint flex min-h-[var(--dc-row)] items-center gap-2 pl-3 pr-1">
      <span className="h-[1.15rem] w-[1.15rem] shrink-0 rounded border border-dashed" style={{ borderColor: "var(--dc-line)" }} aria-hidden />
      <input
        ref={ref}
        className="dc-input text-[0.9rem]"
        placeholder={placeholder}
        aria-label={placeholder}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
        onBlur={add}
        enterKeyHint="done"
      />
      <MicButton onText={(t) => setV((cur) => (cur ? cur + " " : "") + t)} label="Dictate a task" />
    </li>
  );
}

export function UndoIcon() {
  return <Undo2 size={14} />;
}
