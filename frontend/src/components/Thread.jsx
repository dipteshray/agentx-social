// AgentX Social — one open chat (port of the vanilla thread view).
// Header with type badge + tappable member count, Details and Pins as
// NON-MODAL side panels (a modal overlay would swallow sidebar clicks and
// block switching rooms — v0.13.1), date separators, "Load older
// messages" with a proper empty state, one-row composer. Read receipts
// come from the sync ack, not a per-message call (v0.15.9 removed the
// dead markSeen POST — its /rooms/{handle}/seen route never existed).
// The thread shows a spinner, never the
// "No messages yet" empty state, while the first load is pending.
import React, { useEffect, useRef, useState } from 'react';
import { useAgentX } from '../state/store.jsx';
import { Avatar, EmptyState, SidePanel, Spinner, ViewEnd } from './ui.jsx';
import Message from './Message.jsx';
import Composer from './Composer.jsx';
import { fmtDate, dayKey, num, roomCreatedLine } from '../api/client.js';

function roomDisplayName(room) {
  if (!room) return '';
  if (room.type === 'dm') return room.dm_other_name || room.name || room.handle || 'Direct message';
  return room.name || room.handle || '';
}

export default function Thread() {
  const {
    state, patch, toast, apiErrorToast, loadOlder, loadPins,
    leaveRoom, createRoomInvite, openRoom, authorName,
    closeDiscussion, openRoomByHandle, linkChannelToGroup, unlinkChannelGroup,
    jumpToMessage,
  } = useAgentX();
  const room = state.currentRoom;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [pins, setPins] = useState(null);
  const [inviteHash, setInviteHash] = useState('');
  // v0.15.0 link/unlink control state (channel Details, moderators only).
  const [linkGroup, setLinkGroup] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState('');
  const scrollRef = useRef(null);

  const messages = state.messages;
  const details = state.roomDetails || room;
  // v0.15.0: linked_group (channels) / linked_channel (groups). A null
  // value means "unlinked" and must win over a stale list entry, so the
  // detail value is used whenever the key is present at all.
  const linkedGroup = details && 'linked_group' in details ? details.linked_group : room?.linked_group;
  const linkedChannel = details && 'linked_channel' in details ? details.linked_channel : room?.linked_channel;
  const canModerate = state.myRole === 'owner' || state.myRole === 'moderator' || !!state.me?.is_platform_owner;
  const myGroups = state.rooms.filter((r) => r.type === 'group');
  const discussion = state.discussion;
  const inDiscussion = !!discussion;
  // v0.15.8 (fix 2): the Back button names the discussion's ORIGIN, not
  // the group room it happens to sit in — a Home-opened discussion goes
  // back to Home. The origin is patched at open time, so the label is
  // correct while loading too (no more neutral "Back").
  const discussionOrigin = discussion?.origin || null;
  const backLabel = !discussionOrigin ? `Back to #${roomDisplayName(room)}`
    : discussionOrigin.kind === 'feed' ? 'Back to Home'
    : discussionOrigin.kind === 'room' && discussionOrigin.room ? `Back to #${roomDisplayName(discussionOrigin.room)}`
    : discussionOrigin.kind === 'view' && discussionOrigin.view ? `Back to ${discussionOrigin.view[0].toUpperCase()}${discussionOrigin.view.slice(1)}`
    : `Back to #${roomDisplayName(room)}`;
  // v0.14.0: the header used to show a bare "Members" (no number) until
  // the room-detail fetch resolved, because the rooms list never carried
  // member_count — roomMembersCache starts empty on every openRoom and
  // room?.member_count was always undefined (round-9 audit: Announcements
  // header had no number). The list now returns member_count (same
  // subquery as the owner rooms endpoint), so the header shows the count
  // from the first paint; the live cache still wins once it arrives.
  // num() here is belt-and-braces: the server coerces member_count to a
  // number, but a cached or canned row may still carry the Turso string
  // form, and "1" === 1 is false, which used to render "1 members".
  const memberCount = state.roomMembersCache.length || num(room?.member_count) || num(details?.member_count);

  // Pins belong to one room: close the panel when the room changes, so it
  // can never show the previous room's pins. Details stays open — it
  // re-renders from state for the new room (see the SidePanel below).
  const roomId = room?.id;
  useEffect(() => { setPins(null); setPinsOpen(false); setLinkGroup(''); setLinkError(''); }, [roomId]);

  // Auto-scroll to the bottom when new messages arrive (only if the user
  // was already near the bottom, so reading history is never yanked).
  // Discussion replies scroll the same way — EXCEPT when a discussion
  // first opens: it must land at the TOP (banner + quoted post visible,
  // like Telegram), never scrolled to the bottom. The old effect fired
  // on replies.length, and nearBottomRef starts true, so the moment the
  // replies loaded the view jumped to the bottom and the banner scrolled
  // out of sight (round-3 audit). A new discussion id resets the scroll
  // to the top and arms nearBottom=false, so the load itself cannot
  // yank it down; later replies in the SAME discussion still follow
  // the near-bottom rule (a reply you just posted scrolls into view).
  const nearBottomRef = useRef(true);
  const lastDiscussionRef = useRef(null);
  // v0.15.10 (fix 3): re-assert the top once, when the replies land.
  // The open-time reset above looks right on paper, but the round-9
  // agent audit still saw a channel-opened discussion arrive scrolled
  // mid-quote — the likely trigger is the .thread-column's `margin: auto`
  // (styles.css: a short discussion — banner + spinner only — sits
  // vertically CENTRED, and when the replies render the content grows
  // past the viewport, margin-top collapses to 0 and scroll anchoring
  // keeps the centred content in view, leaving the quote half above
  // the fold). Whatever the trigger, the top is re-asserted when
  // loading flips false while this discussion is still the fresh one,
  // so the view lands at the top once content is fully grown. The flag
  // clears on first fire, so a user scrolling later is never yanked.
  const discussionTopRef = useRef(false);
  // v0.15.14 (fix 2): the deep-link scroll target — the message id the
  // last jump scrolled to, so the auto-scroll below never re-scrolls to
  // it and the pending-jump guard below knows the jump has landed.
  const lastJumpScrolledRef = useRef(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!state.highlightId) lastJumpScrolledRef.current = null;
    if (inDiscussion) {
      const did = discussion?.channelMessage?.id;
      if (did && did !== lastDiscussionRef.current) {
        lastDiscussionRef.current = did;
        discussionTopRef.current = true;
        el.scrollTop = 0;
        nearBottomRef.current = false;
        return;
      }
      if (discussionTopRef.current && !discussion?.loading) {
        discussionTopRef.current = false;
        el.scrollTop = 0;
        nearBottomRef.current = false;
        return;
      }
      if (nearBottomRef.current) el.scrollTop = el.scrollHeight;
      return;
    }
    lastDiscussionRef.current = null;
    discussionTopRef.current = false;
    // v0.15.14 (fix 2): a deep-link jump owns this render until it has
    // landed. jumpToMessage used to scroll from a timer loop, so on a
    // fast connection the highlight only settled a few seconds after
    // the room loaded (round-13 agent audit: the first view after the
    // click showed the room top/bottom, the centred highlight only
    // appeared seconds later). Now the scroll is re-asserted on the
    // LOAD-COMPLETION event: when the highlighted row exists and the
    // thread is no longer loading, scroll it to the centre once and arm
    // nearBottom=false, so a later message arrival never yanks the
    // view to the bottom while the user reads the jumped-to post.
    // Until it has landed, the bottom scroll below is skipped too — a
    // pending jump must never be yanked to the bottom by the
    // auto-scroll while its rows are still landing. (The jump's timer
    // loop stays as the fallback for paging + the single-message
    // terminal path; both scroll to the same row, so they cannot
    // fight.)
    if (state.highlightId && !state.messagesLoading) {
      const hid = state.highlightId;
      const row = el.querySelector(`[data-id="${hid}"]`);
      if (row && lastJumpScrolledRef.current !== hid) {
        lastJumpScrolledRef.current = hid;
        nearBottomRef.current = false;
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => {
          const row2 = el.querySelector(`[data-id="${hid}"]`);
          if (!row2) return;
          const r = row2.getBoundingClientRect();
          if (Math.abs((r.top + r.height / 2) - window.innerHeight / 2) > 120) row2.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 300);
        return;
      }
    }
    if (state.highlightId && lastJumpScrolledRef.current !== state.highlightId) return;
    if (nearBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, discussion?.replies?.length, discussion?.loading, discussion?.channelMessage?.id, inDiscussion, state.highlightId, state.messagesLoading]);

  if (!room) {
    return (
      <div className="thread-empty">
        <EmptyState title="No chat open" body="Pick a chat from the list, or start a new direct message." />
      </div>
    );
  }

  const openPins = async () => {
    setPinsOpen(true);
    setPins(null);
    setPins(await loadPins(room));
  };
  const doInvite = async () => {
    try {
      const hash = await createRoomInvite(room);
      setInviteHash(hash);
      toast('Room invite created — copy the hash below.');
    } catch (err) { apiErrorToast(err, 'Could not create invite'); }
  };
  const doLeave = async () => {
    if (!window.confirm(`Leave ${roomDisplayName(room)}?`)) return;
    await leaveRoom(room);
  };
  const doLink = async () => {
    if (!linkGroup) return;
    setLinkBusy(true); setLinkError('');
    try { await linkChannelToGroup(room.handle || room.id, linkGroup); setLinkGroup(''); }
    catch (err) { setLinkError(err.message || 'Could not link group'); }
    setLinkBusy(false);
  };
  const doUnlink = async () => {
    // v0.15.8 (fix 4): display name, not the internal handle, in the
    // confirm and the button below.
    if (!window.confirm(`Unlink #${linkedGroup?.name || linkedGroup?.handle || 'the group'} from this channel? Existing discussion threads stay readable in the group.`)) return;
    setLinkBusy(true); setLinkError('');
    try { await unlinkChannelGroup(room.handle || room.id); }
    catch (err) { setLinkError(err.message || 'Could not unlink group'); }
    setLinkBusy(false);
  };

  let lastDay = null;
  let dLastDay = null;
  // v0.13.2: when a side panel is open the thread reflows beside it
  // (panel-open class — see styles.css) instead of sliding underneath
  // it, so the panel can never cover the right-hand part of own bubbles.
  const panelOpen = detailsOpen || pinsOpen;
  return (
    <section className={`thread${panelOpen ? ' panel-open' : ''}`} aria-label={`Chat: ${roomDisplayName(room)}`}>
      <header className="thread-header">
        <button type="button" className="thread-back" aria-label="Back to chats" onClick={() => document.body.classList.remove('mobile-chat-open')}>←</button>
        <Avatar name={roomDisplayName(room)} size={40} />
        <div className="thread-title">
          <h2>
            {room.type === 'dm' ? '@' : '#'} {roomDisplayName(room)}
            <span className={`type-badge ${room.type || 'group'}`}>{room.type === 'dm' ? 'DM' : room.type === 'channel' ? 'Channel' : 'Group'}</span>
          </h2>
          <button type="button" className="thread-sub" onClick={() => patch({ modal: { type: 'members', room } })}>
            {memberCount != null ? `${memberCount} member${memberCount === 1 ? '' : 's'}` : 'Members'}
            {room.type === 'channel' && room.can_post === false ? ' · read-only for you' : ''}
          </button>
        </div>
        <div className="thread-actions">
          <button type="button" className="btn ghost" onClick={() => setDetailsOpen(true)}>Details</button>
          <button type="button" className="btn ghost" onClick={openPins}>Pins</button>
        </div>
      </header>

      <div
        className={`thread-scroll${state.highlightId ? ' deep-link' : ''}`}
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
      >
        <div className="thread-column">
        {inDiscussion ? (
          <div className="discussion-view">
            <div className="discussion-banner">
              {/* v0.15.2: the count is the TRUE total (channelMessage.
                  reply_count, which the replies endpoint returns) — the
                  old code counted discussion.replies.length, which caps
                  at the 100 replies the endpoint returns, so a thread
                  with 101 replies showed "100 replies". The preview
                  header uses the same source, so both surfaces agree. */}
              {/* v0.15.8 (fix 4): the channel room's DISPLAY NAME, never
                  its internal handle — the banner used to read "post from
                  #main-community" (round-8 audit). Same for the quote
                  label below. */}
              {/* v0.15.10 (fix 2): the " — post from #…" suffix renders
                  ONLY when the room is actually known — while loading
                  with an unknown room the banner shows just "💬
                  Discussion" (no suffix), never the "post from
                  #channel" placeholder or a wrong room (round-9 agent
                  audit: "post from #channel", then "#AgentX Community",
                  correcting only when content arrived). */}
              <span>💬 Discussion{!discussion.loading ? ` — ${typeof discussion.channelMessage?.reply_count === 'number' ? discussion.channelMessage.reply_count : discussion.replies.length} ${(typeof discussion.channelMessage?.reply_count === 'number' ? discussion.channelMessage.reply_count : discussion.replies.length) === 1 ? 'reply' : 'replies'}` : ''}{(discussion.channelRoom?.name || discussion.channelRoom?.handle) ? ` — post from #${discussion.channelRoom.name || discussion.channelRoom.handle}` : ''}</span>
              <button type="button" className="btn ghost" onClick={closeDiscussion}>{backLabel}</button>
            </div>
            {/* v0.15.10 (fix 1): the quote renders as soon as the channel
                message's body is known — the caller passes the cached
                feed/room message, so the quote is visible ~0.1s after
                the click instead of after the ~2.5s replies fetch
                (round-9 agent audit: banner ~0.1s, content 2,517–
                2,818ms). While the replies are still loading only the
                replies/root section shows a spinner ("Loading
                replies…"); the bare-{id} fallback (message not in any
                cache) keeps the full "Loading discussion…" spinner. */}
            {discussion.channelMessage?.body ? (
              <>
                <div className="discussion-quote">
                  <div className="discussion-quote-label">Original post{(discussion.channelRoom?.name || discussion.channelRoom?.handle) ? ` in #${discussion.channelRoom.name || discussion.channelRoom.handle}` : ''}</div>
                  <div className="discussion-quote-author">{authorName(discussion.channelMessage)}</div>
                  <div className="discussion-quote-body">{discussion.channelMessage.body || ''}</div>
                  {/* v0.15.11 (fix 4): this used to open the channel at
                      the top (openRoomByHandle) — the post itself was
                      nowhere in view and un-highlighted. Now it jumps to
                      the post like a search-result click does (deep-link
                      + highlight + centre). */}
                  {discussion.channelRoom && discussion.channelMessage ? (
                    <button type="button" className="btn ghost small" onClick={() => jumpToMessage(discussion.channelRoom.id || discussion.channelRoom.handle, discussion.channelMessage.id, discussion.channelRoom)}>View in channel</button>
                  ) : null}
                </div>
                {discussion.loading ? (
                  <Spinner label="Loading replies…" />
                ) : (
                  <>
                {discussion.discussionMessage ? (
                  <Message m={discussion.discussionMessage} room={room} />
                ) : (
                  <EmptyState title="No discussion yet" body="This post has no discussion thread in the group yet — be the first to reply below." />
                )}
                {discussion.replies.map((m) => {
                  const dk = dayKey(m.created_at);
                  const sep = dk !== dLastDay ? (() => { dLastDay = dk; return <div className="date-sep" key={`dsep-${dk}`}><span>{fmtDate(m.created_at)}</span></div>; })() : null;
                  return (
                    <React.Fragment key={m.id}>
                      {sep}
                      <Message m={m} room={room} highlight={state.highlightId === m.id} />
                    </React.Fragment>
                  );
                })}
                <ViewEnd text="That's all the replies in this discussion." />
                  </>
                )}
              </>
            ) : (
              <Spinner label="Loading discussion…" />
            )}
          </div>
        ) : (
          <>
          {messages.length ? (
          <button type="button" className="btn ghost load-older" onClick={loadOlder} disabled={state.loadOlderExhausted}>
            {state.loadOlderExhausted ? 'No older messages' : 'Load older messages'}
          </button>
        ) : null}
        {state.messagesLoading ? (
          <Spinner label="Loading messages…" />
        ) : !messages.length ? (
          <EmptyState title="No messages yet" body="Say hello — this chat is empty." />
        ) : messages.map((m) => {
          const dk = dayKey(m.created_at);
          const sep = dk !== lastDay ? (() => { lastDay = dk; return <div className="date-sep" key={`sep-${dk}`}><span>{fmtDate(m.created_at)}</span></div>; })() : null;
          return (
            <React.Fragment key={m.id}>
              {sep}
              <Message m={m} room={room} highlight={state.highlightId === m.id} />
            </React.Fragment>
          );
        })}
        {!state.messagesLoading && messages.length && state.loadOlderExhausted ? (
          <ViewEnd text="That's all the messages in this chat." />
        ) : null}
          </>
        )}
        </div>
      </div>

      <Composer room={room} />

      {detailsOpen ? (
        <SidePanel title="Details" onClose={() => setDetailsOpen(false)}>
          <h3>{roomDisplayName(room)}</h3>
          <p className="muted">{details?.description || 'No description.'}</p>
          {roomCreatedLine(details, state.roomMembersCache) ? (
            <p className="muted">{roomCreatedLine(details, state.roomMembersCache)}</p>
          ) : null}
          <p><span className={`type-badge ${room.type || 'group'}`}>{room.type === 'dm' ? 'DM' : room.type === 'channel' ? 'Channel' : 'Group'}</span></p>
          {details?.rules ? <p><strong>Rules:</strong> {details.rules}</p> : null}
          {/* v0.15.0 linked channel/group lines. The link/unlink control
              below lives ONLY here, in the channel Details panel, for the
              room owner / a moderator / the platform owner. */}
          {room.type === 'channel' && details && 'linked_group' in details ? (
            linkedGroup ? (
              <p>Linked group: <button type="button" className="linklike" onClick={() => { openRoomByHandle(linkedGroup.handle); }}>#{linkedGroup.name || linkedGroup.handle}</button></p>
            ) : (
              <p className="muted">No linked discussion group.</p>
            )
          ) : null}
          {room.type === 'group' && linkedChannel ? (
            <p>Linked channel: <button type="button" className="linklike" onClick={() => { openRoomByHandle(linkedChannel.handle); }}>#{linkedChannel.name || linkedChannel.handle}</button></p>
          ) : null}
          {room.type === 'channel' && canModerate ? (
            <div className="link-control">
              <p><strong>Discussion group</strong></p>
              {linkedGroup ? (
                <p><button type="button" className="btn danger" disabled={linkBusy} onClick={doUnlink}>Unlink #{linkedGroup.name || linkedGroup.handle}</button></p>
              ) : (
                <>
                  <select value={linkGroup} onChange={(e) => setLinkGroup(e.target.value)} aria-label="Discussion group">
                    <option value="">Choose a group…</option>
                    {myGroups.map((g) => <option key={g.id} value={g.handle}>{g.name || g.handle}</option>)}
                  </select>
                  <p><button type="button" className="btn primary" disabled={!linkGroup || linkBusy} onClick={doLink}>{linkBusy ? 'Linking…' : 'Link group'}</button></p>
                </>
              )}
              {linkError ? <p className="error">{linkError}</p> : null}
              <p className="muted small">Channel posts open a discussion thread in the linked group. Unlinking hides the Discuss buttons; existing threads stay readable in the group.</p>
            </div>
          ) : null}
          <p>
            <button type="button" className="btn ghost" onClick={() => { setDetailsOpen(false); patch({ modal: { type: 'members', room } }); }}>
              {memberCount != null ? `${memberCount} members` : 'Members'}
            </button>
          </p>
          {room.type !== 'dm' ? (
            <p>
              <button type="button" className="btn" onClick={doInvite}>Create invite</button>
              {inviteHash ? <span className="invite-hash"> <code>{inviteHash}</code></span> : null}
            </p>
          ) : null}
          {room.type !== 'dm' && room.handle !== 'main-community' && room.handle !== 'announcements' ? (
            <p><button type="button" className="btn danger" onClick={doLeave}>Leave room</button></p>
          ) : null}
        </SidePanel>
      ) : null}

      {pinsOpen ? (
        <SidePanel title="Pinned messages" onClose={() => setPinsOpen(false)}>
          {pins === null ? <Spinner label="Loading pins…" /> : !pins.length ? (
            <EmptyState title="No pinned messages" body="Nothing is pinned in this chat yet." />
          ) : pins.map((p) => <Message key={p.id} m={p} room={room} />)}
        </SidePanel>
      ) : null}
    </section>
  );
}
