// The sequences of an open show folder: a search box over a list. Focus stays
// in the search box; Up/Down move the highlight, Enter opens, Esc closes (when
// the list is an overlay) or clears the search.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { fileSize } from './format.ts';
import type { CatalogueEntry } from './player-like.ts';

export interface SequenceListProps {
  entries: CatalogueEntry[];
  currentId?: string; // the entry loaded or loading
  playing: boolean;
  overlay: boolean; // over the player (Esc closes) or the whole screen
  error?: string;
  onRetry?(): void; // Try again, beside the error
  onChoose(entry: CatalogueEntry): void;
  onClose?(): void;
  onPickFolder(): void;
  onPickFiles(): void;
}

function matches(e: CatalogueEntry, q: string): boolean {
  if (q === '') return true;
  const hay = `${e.name} ${e.folder}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

export function SequenceList(p: SequenceListProps) {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => p.entries.filter((e) => matches(e, query.trim())), [p.entries, query]);
  const [active, setActive] = useState(() => Math.max(0, p.entries.findIndex((e) => e.id === p.currentId)));
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const at = Math.min(active, Math.max(0, shown.length - 1));

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const el = listRef.current?.children[at] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [at, shown]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    const page = 8;
    let next = at;
    switch (e.key) {
      case 'ArrowDown':
        next = Math.min(shown.length - 1, at + 1);
        break;
      case 'ArrowUp':
        next = Math.max(0, at - 1);
        break;
      case 'PageDown':
        next = Math.min(shown.length - 1, at + page);
        break;
      case 'PageUp':
        next = Math.max(0, at - page);
        break;
      case 'Enter':
        e.preventDefault();
        if (shown[at]) p.onChoose(shown[at]);
        return;
      case 'Escape':
        e.preventDefault();
        if (query !== '') setQuery('');
        else p.onClose?.();
        return;
      default:
        return;
    }
    e.preventDefault();
    setActive(Math.max(0, next));
  };

  const optionId = (i: number): string => `${listId}-o${i}`;

  return (
    <section className={p.overlay ? 'seqs is-overlay' : 'seqs'} aria-labelledby={`${listId}-title`}>
      <header className="seqs-head">
        <h2 id={`${listId}-title`} className="seqs-title">
          Sequences
        </h2>
        <span className="seqs-count">
          {shown.length === p.entries.length ? `${p.entries.length}` : `${shown.length} of ${p.entries.length}`}
        </span>
        <div className="seqs-head-actions">
          <button type="button" className="btn btn-quiet" onClick={p.onPickFolder}>
            Choose show folder
          </button>
          <button type="button" className="btn btn-quiet" onClick={p.onPickFiles}>
            Choose files
          </button>
          {p.overlay && p.onClose && (
            <button type="button" className="btn btn-quiet" onClick={p.onClose} aria-label="Close the sequence list">
              Close
            </button>
          )}
        </div>
      </header>
      <input
        ref={inputRef}
        className="seqs-search"
        type="search"
        placeholder="Search sequences"
        aria-label="Search sequences"
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={shown[at] ? optionId(at) : undefined}
        aria-autocomplete="list"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
      />
      {p.error && (
        <div className="seqs-error" role="alert">
          <p>{p.error}</p>
          {p.onRetry && (
            <button type="button" className="btn" onClick={p.onRetry}>
              Try again
            </button>
          )}
        </div>
      )}
      <ul ref={listRef} id={listId} className="seqs-list" role="listbox" aria-label="Sequences">
        {shown.map((e, i) => {
          const current = e.id === p.currentId;
          return (
            <li
              key={e.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === at}
              aria-current={current ? 'true' : undefined}
              className={`seqs-item${i === at ? ' is-active' : ''}${current ? ' is-current' : ''}`}
              onPointerMove={() => i !== at && setActive(i)}
              onClick={() => p.onChoose(e)}
            >
              <span className="seqs-name">{e.name}</span>
              <span className="seqs-meta">
                {current && <span className="seqs-now">{p.playing ? 'Playing' : 'Open'}</span>}
                {e.folder && <span className="seqs-folder">{e.folder}</span>}
                <span className="seqs-size">{fileSize(e.size)}</span>
                {!e.hasAudio && <span className="seqs-noaudio">{e.noSong ? 'no song' : 'song not found'}</span>}
              </span>
            </li>
          );
        })}
        {shown.length === 0 && (
          <li className="seqs-none" role="presentation">
            No sequence matches “{query}”.
          </li>
        )}
      </ul>
    </section>
  );
}
