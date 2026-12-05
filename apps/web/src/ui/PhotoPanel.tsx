/**
 * PHOTO → TASK CARDS, in the TASKS tab:
 *   - "Take photo" (camera) or "Choose photos" (gallery): each photo joins
 *     the queue at once, so you can keep taking them while they are read;
 *   - a status line: reading / waiting (offline, reader not running);
 *   - "Review cards": ONE screen with every card read so far, to edit,
 *     move to a folder, drop, or add, before they become tasks.
 */
import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import { LIMITS, type Folder, type TaskMode } from "@pm/shared";
import { draftError, type PhotoDraft } from "../core/actions.ts";
import type { PhotoQueueStatus } from "../core/photo-queue.ts";
import type { PhotoJob } from "../core/ports.ts";
import { CameraIcon, ImageIcon, XIcon } from "./icons.tsx";
import { shrinkPhoto } from "./photo-shrink.ts";
import { useLive, useServices } from "./services.tsx";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Live status of the photo queue (any job or pause change re-reads it). */
function usePhotoStatus(): { status: PhotoQueueStatus | undefined; failed: PhotoJob[] } {
  const { photoQueue } = useServices();
  const [tick, setTick] = useState(0);
  useEffect(() => photoQueue.subscribe(() => setTick((t) => t + 1)), [photoQueue]);
  const status = useLive((s) => s.photoQueue.status(), [tick]);
  const failed = useLive((s) => s.photoQueue.failedJobs(), [tick]);
  return { status, failed: failed ?? [] };
}

export function PhotoPanel({ folderId }: { folderId: string | null }) {
  const { photoQueue } = useServices();
  const { status, failed } = usePhotoStatus();
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const onFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = ""; // the same photo can be picked again
    setError(null);
    setNotice(null);
    for (const file of files) {
      setAdding((n) => n + 1);
      try {
        await photoQueue.add(await shrinkPhoto(file));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not add that photo");
      } finally {
        setAdding((n) => n - 1);
      }
    }
  };

  const busy = status && (status.waiting > 0 || status.reading > 0);
  return (
    <section className="panel photo-panel" aria-label="Tasks from a photo">
      <div className="photo-head">
        <h2>From a photo</h2>
        <div className="photo-pick">
          <label className="ghost small photo-btn">
            <CameraIcon /> Take photo
            <input type="file" accept="image/*" capture="environment" onChange={(e) => void onFiles(e)} hidden />
          </label>
          <label className="ghost small photo-btn">
            <ImageIcon /> Choose photos
            <input type="file" accept="image/*" multiple onChange={(e) => void onFiles(e)} hidden />
          </label>
        </div>
      </div>
      <p className="hint">
        Photograph a handwritten list. It is read on your own server (nothing leaves it) and the photo is thrown away once read. You check every
        card before it is added.
      </p>
      {adding > 0 && <p className="muted">Preparing {plural(adding, "photo")}…</p>}
      {status && busy && <PhotoStatusLine status={status} />}
      {failed.map((j) => (
        <p key={j.id} className="error photo-failed" role="alert">
          A photo could not be read: {j.error ?? "unknown error"}
          <button className="icon" aria-label="Dismiss" onClick={() => void photoQueue.remove([j.id])}>
            <XIcon />
          </button>
        </p>
      ))}
      {status && status.read > 0 && (
        <div className="row">
          <span className="grow">{plural(status.read, "photo")} read: the cards are ready.</span>
          <button className="primary" onClick={() => setReviewing(true)}>
            Review cards
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {reviewing && (
        <PhotoReview
          folderId={folderId}
          onClose={(msg) => {
            setReviewing(false);
            setNotice(msg);
          }}
        />
      )}
    </section>
  );
}

function PhotoStatusLine({ status }: { status: PhotoQueueStatus }) {
  const waiting = status.waiting > 0 ? plural(status.waiting, "photo") : null;
  if (status.pause === "offline") {
    return (
      <p className="photo-status photo-wait" role="status">
        Offline: {waiting} waiting. Reading starts by itself when the server can be reached.
      </p>
    );
  }
  if (status.pause === "reader") {
    return (
      <p className="photo-status photo-wait" role="status">
        The photo reader is not available ({status.message ?? "not running"}): {waiting} waiting. It tries again every minute.
      </p>
    );
  }
  if (status.pause === "signedOut") {
    return (
      <p className="photo-status photo-wait" role="status">
        Sign in again to read the {waiting} waiting.
      </p>
    );
  }
  return (
    <p className="photo-status" role="status">
      Reading {status.reading > 0 ? "a photo" : "…"}
      {status.waiting > 0 ? ` · ${plural(status.waiting, "more")} waiting` : ""}. This can take a minute or two per photo.
    </p>
  );
}

interface Draft extends PhotoDraft {
  key: string;
}

/** "Parent / Child" for every live folder, sorted, for the folder picker. */
function folderPaths(folders: readonly Folder[]): { id: string; path: string }[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path = (f: Folder): string => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (let cur: Folder | undefined = f; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
      seen.add(cur.id);
      names.unshift(cur.name);
    }
    return names.join(" / ");
  };
  return folders.map((f) => ({ id: f.id, path: path(f) })).sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * ONE review screen for every photo read so far. Nothing becomes a task
 * until "Add". Cards that are exactly a task already in their folder are
 * dropped silently; exactly a deleted one there brings it back.
 */
function PhotoReview({ folderId, onClose }: { folderId: string | null; onClose: (notice: string | null) => void }) {
  const { photoQueue, photos } = useServices();
  const folders = useLive((s) => s.store.listFolders(), []);
  const paths = useMemo(() => folderPaths(folders ?? []), [folders]);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [jobIds, setJobIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  // The cards read so far, taken once: photos read meanwhile wait for the next review.
  useEffect(() => {
    let alive = true;
    void photoQueue.readCards().then((rows) => {
      if (!alive) return;
      setJobIds([...new Set(rows.map((r) => r.jobId))]);
      setDrafts(rows.map((r, i) => ({ key: `${r.jobId}:${i}`, ...r.card, folderId })));
    });
    return () => {
      alive = false;
    };
  }, [photoQueue, folderId]);

  const edit = (key: string, patch: Partial<Draft>) => setDrafts((ds) => ds && ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  const add = async () => {
    if (!drafts) return;
    setError(null);
    const bad = drafts.map(draftError).find(Boolean);
    if (bad) {
      setError(bad);
      return;
    }
    setBusy(true);
    try {
      const r = await photos.importCards(drafts.map(({ key: _, ...d }) => ({ ...d, title: d.title.trim(), description: d.description?.trim() || null })));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      await photoQueue.remove(jobIds);
      const n = r.created + r.restored;
      onClose(n > 0 ? `${plural(n, "card")} added on top of your priority list. Press ✓ there to make it count.` : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the cards");
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    await photoQueue.remove(jobIds);
    onClose(null);
  };

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose(null)}>
      <div className="modal photo-review" role="dialog" aria-modal="true" aria-label="Review cards from photos">
        <div className="modal-head">
          <h2>Review cards</h2>
          <button className="icon" aria-label="Close (keep the cards for later)" title="Close: the cards stay for later" onClick={() => onClose(null)}>
            <XIcon />
          </button>
        </div>
        {!drafts ? (
          <p className="muted">Loading…</p>
        ) : (
          <>
            <p className="hint">Edit anything the reader got wrong, pick a folder, remove what is not a task. The first card goes on top.</p>
            {drafts.length === 0 && <p className="muted">No tasks were found in the photos.</p>}
            <ol className="photo-cards">
              {drafts.map((d, i) => (
                <li key={d.key} className="photo-card">
                  <div className="row">
                    <span className="photo-num">{i + 1}</span>
                    <input
                      className="grow"
                      aria-label={`Card ${i + 1} title`}
                      value={d.title}
                      maxLength={LIMITS.titleMax}
                      onChange={(e) => edit(d.key, { title: e.target.value })}
                    />
                    <button className="icon" aria-label={`Remove card ${i + 1}`} onClick={() => setDrafts((ds) => ds && ds.filter((x) => x.key !== d.key))}>
                      <XIcon />
                    </button>
                  </div>
                  <textarea
                    aria-label={`Card ${i + 1} description`}
                    placeholder="Description (optional)"
                    rows={2}
                    maxLength={LIMITS.descriptionMax}
                    value={d.description ?? ""}
                    onChange={(e) => edit(d.key, { description: e.target.value })}
                  />
                  <div className="row photo-card-opts">
                    <label className="grow">
                      <span className="muted">Folder</span>
                      <select aria-label={`Card ${i + 1} folder`} value={d.folderId ?? ""} onChange={(e) => edit(d.key, { folderId: e.target.value || null })}>
                        <option value="">Top level</option>
                        {paths.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.path}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span className="muted">Mode</span>
                      <select aria-label={`Card ${i + 1} mode`} value={d.mode} onChange={(e) => edit(d.key, { mode: e.target.value as TaskMode })}>
                        <option value="sync">sync</option>
                        <option value="async">async</option>
                      </select>
                    </label>
                  </div>
                </li>
              ))}
            </ol>
            <button
              className="ghost small"
              onClick={() => setDrafts((ds) => [...(ds ?? []), { key: `new:${Date.now()}`, title: "", description: null, mode: "sync", folderId }])}
            >
              + Add a card
            </button>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="row photo-actions">
              {discarding ? (
                <>
                  <span className="grow">Throw away every card here?</span>
                  <button className="danger small" onClick={() => void discard()}>
                    Throw away
                  </button>
                  <button className="ghost small" onClick={() => setDiscarding(false)}>
                    Keep
                  </button>
                </>
              ) : (
                <>
                  <button className="ghost small grow-none" onClick={() => setDiscarding(true)}>
                    Discard all
                  </button>
                  <span className="grow" />
                  <button className="primary" disabled={busy || drafts.length === 0} onClick={() => void add()}>
                    Add {plural(drafts.length, "card")}
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
