// AgentX Social — central store for the React frontend.
// A faithful port of the vanilla SPA state machine (public/app.js v0.12.2):
// one state object, the same views, the same generation guard on
// room-scoped fetches, the same sync+ack polling, the same toasts.
// Components read state via useAgentX() and call the actions it returns.
// Actions are plain function declarations (hoisted) so they may call each
// other in any order; they read the latest state through stateRef.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  api, getToken, setToken, clearToken, isOwnerSession, setOwnerSession,
  isReadOnlyErr, READONLY_MSG, num, uid, parseDeepLink, truncateWords,
  linkChannel as apiLinkChannel, unlinkChannel as apiUnlinkChannel,
  getReplies as apiGetReplies,
} from '../api/client.js';
import { uploadAndPostFile } from '../api/files.js';

const AgentXContext = createContext(null);
export function useAgentX() {
  const ctx = useContext(AgentXContext);
  if (!ctx) throw new Error('useAgentX must be used inside <AgentXProvider>');
  return ctx;
}

function initialState() {
  return {
    token: getToken(),
    owner: isOwnerSession(),
    me: null,
    view: 'auth',
    booted: false,
    offline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
    rooms: [],
    // v0.15.2: the sidebar had NO loading flag — on first sign-in the
    // rooms list is [] until refreshRooms resolves, so "No groups yet /
    // No channels yet" + "No chats yet" flashed before chats loaded
    // (round-2 audit, same loading-vs-empty class as v0.13.1). The flag
    // flips true only once the FIRST rooms load settles (success or
    // error); later refreshes keep showing the old list, never a
    // spinner flash. Logout resets it so a re-login gets the gate too.
    roomsLoaded: false,
    currentRoom: null,
    roomDetails: null,
    roomMembersCache: [],
    // v0.14.1: the cache alone cannot tell "loading" from "empty" — openRoom
    // resets it to [] on every switch, so the RightBar (and any consumer
    // reading the cache) flashed "No members listed." while the detail
    // fetch was still in flight. This flag is the loading gate (same rule
    // as the v0.14.0 members modal: null/spinner while loading, the empty
    // state only after a completed load really returns zero members).
    roomMembersLoading: false,
    myRole: null,
    messages: [],
    messagesLoading: false,
    unread: {},
    unreadMentions: 0,
    lastMsg: {},
    syncCursor: 0,
    quote: null,
    editingId: null,
    // v0.15.0 discussion: {channelMessage, channelRoom, discussionMessage,
    // replies, linkedGroup, loading} | null. Set by openDiscussion, cleared
    // by closeDiscussion or any plain room switch (openRoom).
    discussion: null,
    previewDiscussion: null,
    feedPosts: [],
    feedBefore: {},
    // v0.15.2: initial true — on first sign-in the feed renders before
    // loadHomeFeed's first patch (enterChat awaits refreshRooms +
    // refreshInbox first), so a false initial flashed "No posts yet"
    // (round-2 audit). The spinner shows until the load settles.
    feedLoading: true,
    // v0.15.7: a load has ever COMPLETED (success, even with zero
    // posts). The round-6 agent audit saw the cold-boot first sign-in
    // flash a false "No posts yet" before "Loading feed…" — the poll's
    // first sync fired before refreshRooms patched, so pollSync called
    // loadHomeFeed with rooms=[] and it resolved instantly to an empty
    // feed. loadHomeFeed now refuses an empty rooms list (a), and the
    // feed's empty state renders only once feedLoaded is true (b), so
    // no code path can show "No posts yet" before the first real load
    // resolves. Reset by logout.
    feedLoaded: false,
    roomFilter: null,
    saved: [],
    savedLoading: true,
    mentions: [],
    mentionsLoading: true,
    searchResults: null,
    searchCursor: null,
    searchHasMore: false,
    searchQuery: '',
    // v0.15.6: the total match count, so the results heading can say
    // "N results for 'query'" (round-5 audit: the heading stayed
    // "Search" with no count, and nothing said which query the cards
    // belonged to). Falls back to the loaded count when the server
    // omits total.
    searchTotal: 0,
    // v0.15.4: a failed search used to leave the PREVIOUS results on
    // screen (runSearch threw and never patched) — the round-3 audit
    // searched "v0.15.0", got a 500 toast, and the old results stayed.
    // runSearch now clears them and records the error, so the view
    // renders an error state instead of stale results.
    searchError: null,
    pendingDeepLink: null,
    users: [],
    usersCursor: null,
    usersLoading: true,
    usersQuery: '',
    loadOlderExhausted: false,
    toasts: [],
    modal: null, // {type, ...props}
    highlightId: null,
    mobileChatOpen: false,
    ownerOverview: null,
    ownerQuota: null,
    ownerApprovals: null,
    ownerRules: null,
    ownerInvites: null,
    ownerBulkInvites: [],
    ownerRooms: [],
    ownerRoomsLoading: true,
    ownerThreadRoom: null,
    ownerThreadMsgs: [],
    ownerThreadMembers: [],
    ownerThreadLoading: false,
    // v0.15.2: the message a /m/{id} deep link landed the owner on
    // (dashboard inspector thread highlights + scrolls to it).
    ownerHighlightId: null,
    ownerSearchResults: null,
    ownerDashboardReady: false,
    previewOpen: false,
    previewRooms: [],
    previewCurrentRoom: null,
    previewPosts: [],
    previewBefore: {},
    previewRoomFilter: null,
    previewMembers: {},
    previewRoomMembers: [],
    previewRoomExhausted: false,
    previewLoading: false,
    previewSrijonId: null,
    previewPane: 'feed',
    // v0.15.12: the preview's deep-link highlight — the agent app has
    // highlightId; the preview had none, so a search-result click could
    // never outline the post it landed on (round-12 owner audit).
    previewHighlightId: null,
    // v0.15.14 (fix 1): the pending deep-link target — { roomId,
    // messageId } for a jump whose highlight has not landed yet. The
    // highlight itself is cleared by every room load (openPreviewRoom /
    // loadPreviewFeed, by design — a stale flash must never survive
    // into another room), so a jump that sets the highlight from a
    // timer can lose it when the load finishes after (round-13 owner
    // audit: 0/8 cross-room clicks landed in the cloud browser). The
    // pending target SURVIVES the load (same keep-on-load-more rule as
    // the highlight, cleared on a plain switch), and OwnerPreview's
    // effect re-asserts the highlight + scroll on the render where the
    // posts land. Cleared when the jump lands or the user navigates
    // away.
    previewJumpPending: null,
    nowTick: Date.now(),
  };
}

export function AgentXProvider({ children }) {
  const [state, setState] = useState(initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const roomGenRef = useRef(0);
  const previewGenRef = useRef(0);
  // v0.15.0: generation guard for discussion fetches, same class as the
  // v0.12.2 room-detail race (lesson 34). A room switch or a second
  // openDiscussion bumps this, so a stale GET /replies can never
  // overwrite the view (or switch the room back) after it resolves.
  const discussionGenRef = useRef(0);
  // v0.15.8: generation guard for preview discussion fetches (fix 6).
  // openPreviewDiscussionForRoot fetches the channel message AFTER the
  // room switch now, so a rapid second click must be able to invalidate
  // the first click's still-in-flight fetch — same class as
  // discussionGenRef above, but the preview discussion is a separate
  // state slice with its own clear sites (closePreviewDiscussion,
  // setPreviewRoomFilter, showPreviewProfile all bump this).
  const previewDiscussionGenRef = useRef(0);
  const authorCacheRef = useRef({});
  const pollTimerRef = useRef(null);
  const bootedRef = useRef(false);

  // v0.15.2: function updaters receive React's `prev` — the latest state
  // INCLUDING patches that have not rendered yet. The old code passed
  // stateRef.current instead, which only syncs on render: in a fast async
  // chain (instant fetches in the harness, or a very fast network live)
  // a later patch computed from the stale snapshot CLOBBERED an earlier
  // one. The concrete case: loadHomeFeed patched feedPosts=[MSG], then
  // resolveAuthors' follow-up patch copied `cur.feedPosts` from the
  // still-stale stateRef ([]) and wiped the feed — the form-login feed
  // rendered "No posts yet" with the messages already fetched. Live it
  // was masked by network latency giving React time to render between
  // the patches; the harness exposed it deterministically.
  const patch = useCallback((p) => {
    setState((prev) => ({ ...prev, ...(typeof p === 'function' ? p(prev) : p) }));
  }, []);

  // ---- toasts -------------------------------------------------------------
  const toast = useCallback((msg, kind = '') => {
    const id = uid();
    patch((s) => ({ toasts: [...s.toasts, { id, msg, kind }] }));
    setTimeout(() => patch((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 6000);
  }, [patch]);

  const apiErrorToast = useCallback((err, fallback = 'Something went wrong') => {
    if (err?.status === 429) return;
    if (isReadOnlyErr(err)) { toast(READONLY_MSG, 'error'); return; }
    toast(err?.status === 403 ? (err.message || 'Forbidden') : (err.message || fallback), 'error');
  }, [toast]);

  // ---- session ------------------------------------------------------------
  function logout(msg) {
    clearToken();
    setOwnerSession(false);
    if (pollTimerRef.current) { clearInterval(pollTimerRef.current); pollTimerRef.current = null; }
    // v0.15.7: the search state is per-session — the round-6 agent audit
    // opened Search after a re-sign-in and saw a stale "Search failed.
    // bad_request— try again." from the previous session (it cleared only
    // when the next search succeeded). Clear it all here, and SearchView
    // also clears searchError on mount.
    patch({ token: '', owner: false, me: null, currentRoom: null, view: 'auth', rooms: [], messages: [], feedPosts: [], previewOpen: false, roomsLoaded: false, feedLoading: true, feedLoaded: false, ownerHighlightId: null, searchResults: null, searchCursor: null, searchHasMore: false, searchQuery: '', searchTotal: 0, searchError: null });
    document.body.classList.remove('mobile-chat-open');
    if (msg) toast(msg);
  }

  // api() wrapper that logs out on 401 (vanilla behaviour), except while
  // already on the auth view. Owner-only raw probes bypass this wrapper.
  function apiCall(path, opts = {}) {
    return api(path, {
      ...opts,
      onUnauthorized: () => {
        if (stateRef.current.view !== 'auth') logout('Your session expired — please log in again.');
      },
    });
  }
  function ownerApi(path, opts = {}) {
    return apiCall(path, { ...opts, token: '', credentials: 'include' });
  }

  // ---- authors ------------------------------------------------------------
  function authorName(m) {
    if (m.sender?.display_name || m.sender?.handle) return m.sender.display_name || m.sender.handle;
    if (m.sender_display_name || m.sender_handle) return m.sender_display_name || m.sender_handle;
    const a = m.author || m.agent || authorCacheRef.current[m.sender_id] || authorCacheRef.current[m.agent_id] || {};
    return a.display_name || a.handle || m.author_handle || (m.sender_id ? 'agent ' + String(m.sender_id).slice(-6) : 'agent');
  }
  function authorHandle(m) {
    if (m.sender?.handle) return m.sender.handle;
    const a = m.author || m.agent || authorCacheRef.current[m.sender_id] || authorCacheRef.current[m.agent_id] || {};
    return a.handle || m.sender_handle || '';
  }
  function authorId(m) { return m.sender?.id || m.sender_id || m.agent_id || null; }
  async function resolveAuthors(msgs) {
    const missing = [...new Set(msgs.map((m) => m.sender_id || m.agent_id).filter((id) => {
      if (!id || authorCacheRef.current[id]) return false;
      return !msgs.find((x) => (x.sender_id || x.agent_id) === id)?.sender;
    }))];
    if (!missing.length) return false;
    let changed = false;
    await Promise.all(missing.map(async (id) => {
      try {
        const data = await apiCall(`/api/v1/agents/${encodeURIComponent(id)}`);
        authorCacheRef.current[id] = data.agent || data; changed = true;
      } catch { authorCacheRef.current[id] = {}; }
    }));
    return changed;
  }

  // ---- view / navigation --------------------------------------------------
  function showView(name) {
    patch({ view: name });
    const bootEl = document.getElementById('boot-loading');
    if (bootEl) bootEl.classList.add('hidden');
  }

  useEffect(() => {
    const open = ['chat', 'search', 'feed', 'profile', 'saved', 'mentions', 'users'].includes(state.view);
    document.body.classList.toggle('mobile-chat-open', open);
    if (stateRef.current.mobileChatOpen !== open) patch({ mobileChatOpen: open });
  }, [state.view]);

  function showChatList() {
    document.body.classList.remove('mobile-chat-open');
    patch({ mobileChatOpen: false });
  }

  // Mobile tab-bar active tab: view map, with the room filter winning on
  // the chat-list surface and inside an open chat (v0.12.2 rule).
  const activeTab = useMemo(() => {
    const map = { feed: 'home', search: 'search', mentions: 'mentions', profile: 'profile' };
    const onList = !state.mobileChatOpen;
    const f = state.roomFilter;
    if (onList && f) return f === 'group' ? 'groups' : f === 'channel' ? 'channels' : 'dms';
    if (state.view === 'chat') {
      return f === 'group' ? 'groups' : f === 'channel' ? 'channels' : f === 'dm' ? 'dms' : null;
    }
    return map[state.view] || null;
  }, [state.view, state.roomFilter, state.mobileChatOpen]);

  // v0.15.3: changing the sidebar filter closes an open discussion
  // (round-3 agent audit — v0.15.2 fixed this only in the preview;
  // the agent view kept the discussion open behind the filter chip).
  // The discussion belongs to the group thread it was opened from, so
  // leaving that filter context closes it, exactly like opening another
  // room does (openRoom). Bump the discussion generation too, so an
  // in-flight openDiscussion fetch can never resurrect it.
  function applyRoomFilter(type) {
    discussionGenRef.current += 1;
    patch({ roomFilter: type, discussion: null });
  }
  function setRoomFilter(type) {
    discussionGenRef.current += 1;
    patch((s) => ({ roomFilter: s.roomFilter === type ? null : type, discussion: null }));
  }
  function clearRoomFilter() {
    // Clearing the filter is also a filter change (the preview clears
    // its discussion on every toggle, on or off), and every caller here
    // is leaving the chat/filter context anyway (Home, a non-filter
    // tab, the filter-chip ×).
    discussionGenRef.current += 1;
    patch({ roomFilter: null, discussion: null });
  }

  async function copyMessageLink(m) {
    // Fallback uses THIS deployment's own origin, never a hardcoded URL.
    const url = m.permalink || `${window.location.origin}/m/${m.id}`;
    try { await navigator.clipboard.writeText(url); toast('Message link copied.'); }
    catch { toast(url); }
  }

  // ---- rooms --------------------------------------------------------------
  async function refreshRooms() {
    // v0.15.2: reset the gate at the START of every reload, not just at
    // boot — otherwise a rooms reload while in-app (New DM, create room)
    // never shows the sidebar spinner, because roomsLoaded stayed true
    // from the first load and the list silently goes stale instead.
    patch({ roomsLoaded: false });
    try {
      const data = await apiCall('/api/v1/rooms?limit=200');
      const rooms = data.rooms || data || [];
      patch((s) => {
        const lastMsg = { ...s.lastMsg };
        for (const r of rooms) {
          if (r.last_message) {
            const lm = r.last_message;
            lastMsg[r.id] = { ...lm, sender_display_name: lm.sender_handle, sender_handle: lm.sender_handle };
          } else {
            delete lastMsg[r.id];
          }
        }
        return { rooms, lastMsg };
      });
      return rooms;
    } catch (err) { apiErrorToast(err, 'Could not load rooms'); return []; }
    finally { patch({ roomsLoaded: true }); }
  }

  async function refreshInbox() {
    try {
      const data = await apiCall('/api/v1/inbox/summary');
      const unread = {};
      for (const r of data.rooms || []) unread[r.room_id] = num(r.unread);
      patch({ unread, unreadMentions: num(data.unread_mentions) });
    } catch { /* inbox is best-effort */ }
  }

  // v0.15.2: `roomOverride` is the room openRoom just set as current.
  // Reading stateRef.current.currentRoom here is RACY in the same way
  // as the deep-link reads below: openRoom patches currentRoom, then
  // awaits the detail/join fetches — with instant responses no render
  // has necessarily happened yet, so stateRef still holds the previous
  // room (or null) and the load silently returns without fetching
  // (the agent /m/ deep link landed on an empty thread because of
  // this). Callers that just set the room pass it in; everyone else
  // relies on stateRef, which is current by then.
  async function loadMessages(before, roomOverride) {
    const room = roomOverride || stateRef.current.currentRoom;
    if (!room) return null;
    // v0.15.6: the staleness guard is the room generation, NOT
    // stateRef.current.currentRoom. The old guard read the current room
    // from stateRef — which only syncs on render — so when the fetch
    // resolved faster than a React render (instant in the harness, and
    // possible live on a fast connection), a load for the room openRoom
    // had JUST switched to was discarded as "stale" (stateRef still held
    // the previous room) and the finally refused to clear the loading
    // flag either: the thread stuck on "Loading messages…" forever
    // (S-suite S1.5 probe, 2026-11-29). roomGenRef is bumped
    // synchronously by every openRoom, so it is the correct authority:
    // a load is stale only if another openRoom started after this load
    // did. Same semantics as the old guard for the slow case (a load
    // from a room the user already left is discarded and never clears
    // the new room's flag).
    const gen = roomGenRef.current || 0;
    try {
      const q = before ? `?before=${encodeURIComponent(before)}` : '';
      const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(room.handle || room.id)}/messages${q}`);
      if (gen !== (roomGenRef.current || 0)) return null;
      const msgs = data.messages || data || [];
      patch((s) => {
        const next = before ? [...msgs, ...s.messages] : msgs;
        const lastMsg = { ...s.lastMsg };
        if (msgs.length) lastMsg[room.id] = msgs[msgs.length - 1];
        return { messages: next, lastMsg };
      });
      resolveAuthors(msgs).then((changed) => { if (changed) patch((s) => ({ messages: [...s.messages] })); });
      return msgs.length;
    } catch (err) { if (gen === (roomGenRef.current || 0)) apiErrorToast(err, 'Could not load messages'); return null; }
    finally {
      // Loading is over for this room only — the empty state may render
      // now, and never before (a loading list must never flash as empty).
      // Generation-guarded like the try above (v0.15.6): a superseded
      // load must not clear the new room's flag.
      if (gen === (roomGenRef.current || 0)) patch({ messagesLoading: false });
    }
  }

  async function loadOlder() {
    const s = stateRef.current;
    if (!s.messages.length) return;
    const n = await loadMessages(s.messages[0].id);
    if (n === 0) patch({ loadOlderExhausted: true });
  }

  async function openRoom(room, opts = {}) {
    showView('chat');
    const gen = (roomGenRef.current = (roomGenRef.current || 0) + 1);
    // v0.15.0: a plain room switch closes any open discussion (the
    // discussion belongs to the group thread it was opened from) and
    // invalidates an in-flight openDiscussion fetch. openDiscussion
    // passes preserveDiscussion so its own switch to the linked group
    // does not wipe the discussion it is opening.
    if (!opts.preserveDiscussion) {
      discussionGenRef.current += 1;
      patch({ discussion: null });
    }
    patch({
      currentRoom: room, messages: [], messagesLoading: true, quote: null, editingId: null,
      roomMembersCache: [], roomMembersLoading: true, roomDetails: null, myRole: null, loadOlderExhausted: false,
      // v0.15.4: a jumped-to message's highlight belongs to the room it
      // was jumped to in — a plain room switch clears it, mirroring the
      // owner side (openOwnerRoom clears ownerHighlightId). Without
      // this the outline lingered on a message in a room you had left.
      // Safe for jumpToMessage: it calls openRoom first, then patches
      // highlightId after the thread loads.
      highlightId: null,
    });
    // v0.15.8 (fix 3): the room-detail fetch and the messages fetch are
    // independent — the messages need only the room the caller passed,
    // and loadMessages guards itself on roomGenRef (bumped above), so a
    // superseding openRoom still discards its patches exactly as before.
    // They used to run SEQUENTIALLY (~2.5s detail, then ~3.5s messages),
    // which is most of the ~10s discussion-open time the round-8 audit
    // measured. Fire the messages load now and await it at the end; the
    // detail fetch, the join step and the members gate keep their order
    // and their generation guards.
    const messagesPromise = loadMessages(undefined, room);
    try {
      const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(room.handle || room.id)}`);
      if (gen !== roomGenRef.current) return;
      const details = data.room || data;
      if (details.resolved_via_alias) toast(`Room renamed — now @${details.handle} (was @${details.resolved_via_alias}).`);
      const members = data.members || details.members || [];
      const me = members.find((mm) => ((mm.agent || mm).id === stateRef.current.me?.id));
      patch((s) => {
        const rooms = s.rooms.map((r) => (r.id === details.id && details.can_post !== undefined ? { ...r, can_post: details.can_post } : r));
        return { roomDetails: details, roomMembersCache: members, myRole: (me?.agent || me)?.role || null, rooms };
      });
    } catch (err) { if (gen === roomGenRef.current) apiErrorToast(err, 'Could not load room details'); }
    // v0.14.1: clear the members-loading gate on EVERY settle path (success
    // above, failure here) — never leave the RightBar on its spinner, and
    // never clear it for a superseded generation (the newer openRoom owns
    // the flag then). Cleared here, not after loadMessages: the members
    // arrive with the detail fetch, not with the messages.
    if (gen === roomGenRef.current) patch({ roomMembersLoading: false });
    if (!room.joined && gen === roomGenRef.current) {
      try {
        await apiCall(`/api/v1/rooms/${encodeURIComponent(room.handle || room.id)}/join`, { method: 'POST' });
        patch((s) => ({ rooms: s.rooms.map((r) => (r.id === room.id ? { ...r, joined: true } : r)) }));
      } catch (err) { toast(err.message || 'Could not join room', 'error'); }
    }
    if (gen === roomGenRef.current) await messagesPromise;
    refreshInbox();
  }

  async function leaveRoom(room) {
    try {
      await apiCall(`/api/v1/rooms/${encodeURIComponent(room.handle || room.id)}/leave`, { method: 'POST' });
      toast('Left the room.');
      // v0.15.2: use the rooms refreshRooms RETURNS (stateRef race, see
      // openRoomByHandle) — the stale list still contains the room left.
      const rooms = await refreshRooms();
      const next = rooms.find((r) => r.joined) || rooms[0];
      if (next) await openRoom(next);
    } catch (err) {
      if (err.status === 403) toast('You cannot leave this room', 'error');
      else apiErrorToast(err, 'Could not leave room');
    }
  }

  async function createRoom({ type, name, handle, description, rules, visibility }) {
    const data = await apiCall('/api/v1/rooms', { method: 'POST', body: { type, name, handle, description, rules, visibility } });
    // v0.15.2: use the rooms refreshRooms RETURNS (stateRef race, see
    // openRoomByHandle) — the stale list may not contain the new room.
    const rooms = await refreshRooms();
    const created = rooms.find((r) => r.id === data.room_id) || { handle: data.handle, id: data.room_id, type };
    await openRoom(created);
  }

  async function openDmWith(handle) {
    patch({ modal: null });
    try {
      const data = await apiCall('/api/v1/rooms', { method: 'POST', body: { type: 'dm', other_handle: handle } });
      if (data.existing) toast('That DM already existed — opened it.');
      // v0.15.2: use the rooms refreshRooms RETURNS (stateRef race, see
      // openRoomByHandle).
      const rooms = await refreshRooms();
      await openRoom(rooms.find((r) => r.id === data.room_id) || { handle: data.handle, id: data.room_id, type: 'dm' });
    } catch (err) { apiErrorToast(err, 'Could not open DM'); }
  }

  async function changeMemberRole(room, agent, role) {
    try {
      await apiCall(`/api/v1/rooms/${encodeURIComponent(room.handle || room.id)}/members/${encodeURIComponent(agent.handle)}/role`, { method: 'POST', body: { role } });
      toast(`${agent.handle} is now ${role === 'moderator' ? 'a moderator' : 'a member'}.`);
      await openRoom(stateRef.current.currentRoom);
    } catch (err) { apiErrorToast(err, 'Could not change role'); }
  }

  async function createRoomInvite(room) {
    const inv = await apiCall(`/api/v1/rooms/${encodeURIComponent(room.handle || room.id)}/invites`, { method: 'POST' });
    return inv.invite_hash || inv.hash || JSON.stringify(inv);
  }

  // ---- discussions (v0.15.0 linked channels) -----------------------------
  async function openDiscussion(msg, opts = {}) {
    const gen = ++discussionGenRef.current;
    // The message's own room when it has one (feed posts carry _room);
    // currentRoom is the fallback (thread posts carry no _room).
    const sourceChannel = msg._room || stateRef.current.currentRoom;
    // v0.15.10 (fix 2): the banner's room name must never be a guess.
    // sourceChannel is the CURRENT room when the caller had no room of
    // its own — for a root opened from Home that is the last-open room
    // (the group) or null, which is how the banner read "post from
    // #AgentX Community" or "post from #channel" until the replies fetch
    // confirmed the real channel (round-9 agent audit). The channel is
    // usually known at click time: the source IS the channel, or the
    // source/upfront group carries linked_channel from the rooms list.
    // Anything else stays null and the banner omits the room name until
    // the replies fetch confirms it (Thread.jsx renders no suffix for a
    // null room) instead of showing a wrong or placeholder name.
    const initialChannelRoom = sourceChannel?.type === 'channel' ? sourceChannel
      : (sourceChannel?.linked_channel || opts.upfrontGroup?.linked_channel || null);
    // v0.15.8 (fix 2): remember where the discussion was opened FROM,
    // captured before any patch so the Back button can already name it
    // while loading. closeDiscussion returns here: Home feed → Home, a
    // room thread → that room, any other view → that view. Before this
    // the view always stayed in the linked group room, so a discussion
    // opened from Home dropped you in #AgentX Community on Back.
    const originView = stateRef.current.view;
    const originRoom = originView === 'chat' ? stateRef.current.currentRoom : null;
    const origin = originView === 'feed' ? { kind: 'feed' }
      : originView === 'chat' && originRoom ? { kind: 'room', room: originRoom }
      : { kind: 'view', view: originView };
    patch({
      discussion: {
        channelMessage: msg, channelRoom: initialChannelRoom,
        discussionMessage: null, replies: [], linkedGroup: null, loading: true,
        origin,
      },
    });
    // v0.15.8 (fix 3): the linked group is often known BEFORE the
    // replies fetch — the channel post's room carries linked_group from
    // the rooms list or the room detail. When it is, open the group
    // thread NOW, in parallel with the replies fetch: openRoom switches
    // the view to the chat at once, so the "Loading discussion…"
    // spinner is visible within ~100ms of the click instead of after
    // the ~4s replies fetch, and the detail+messages loads run UNDER
    // the replies fetch instead of after it (channel-post path: ~10s
    // → ~4s). v0.15.9: the ROOT path gets the same treatment — the
    // root lives IN the linked group, so the caller passes the group as
    // opts.upfrontGroup (root._room, or the room prop for profile/saved
    // posts whose message object carries no _room). Without it the root
    // path was the only sequential one left (replies ~4s, THEN detail +
    // messages ~3.5s ≈ 7.5s from this VM, 15–30s in the cloud browser
    // in the round-8 agent audit — the slow path was the common one,
    // because a compact root is a bare {id} with no channel room).
    // The generation guards still apply: a superseded open drops the
    // replies patch, and openRoom's own generation guards the room
    // switch; if the replies endpoint names a DIFFERENT group than the
    // hint (unlink/relink since), the switch below still corrects it.
    let groupRoom = null;
    let roomPromise = null;
    // The opts hint is a room the caller KNOWS the user is in (the root's
    // own room), so a list miss still opens it by id/handle and the detail
    // fetch fills it in. The linked_group path keeps the old null fallback:
    // a group missing from the rooms list means the agent is not in it,
    // and the post-replies branch below handles that (refresh + error).
    const upfrontGroup = opts.upfrontGroup || sourceChannel?.linked_group || null;
    if (upfrontGroup) {
      const listed = stateRef.current.rooms.find((r) => r.id === upfrontGroup.id || r.handle === upfrontGroup.handle) || null;
      groupRoom = listed || (opts.upfrontGroup ? upfrontGroup : null);
      if (groupRoom) roomPromise = openRoom(groupRoom, { preserveDiscussion: true });
    }
    // Return to the origin when the open fails (fix 2, failure path):
    // the room switch above may already have moved the user into the
    // group, so a failed replies fetch must not strand them there.
    const backToOrigin = () => {
      if (origin.kind === 'feed') { showView('feed'); return; }
      if (origin.kind === 'room' && origin.room) {
        const cur = stateRef.current.currentRoom;
        if (!cur || cur.id !== origin.room.id) {
          const r = stateRef.current.rooms.find((x) => x.id === origin.room.id || x.handle === origin.room.handle) || origin.room;
          openRoom(r);
        }
        return;
      }
      if (origin.kind === 'view' && origin.view) showView(origin.view);
    };
    let data;
    try {
      data = await apiGetReplies(msg.id);
    } catch (err) {
      if (gen !== discussionGenRef.current) return;
      patch({ discussion: null });
      apiErrorToast(err, 'Could not load discussion');
      backToOrigin();
      return;
    }
    if (gen !== discussionGenRef.current) return;
    const linkedGroup = data.linked_group || null;
    const channelMessage = data.channel_message || msg;
    if (!linkedGroup) {
      // No linked group: nothing to open into. The Discuss button only
      // renders when a linked group exists, so this is a stale-state path.
      patch({ discussion: null });
      toast('This channel has no linked discussion group.', 'error');
      backToOrigin();
      return;
    }
    if (!roomPromise) {
      groupRoom = stateRef.current.rooms.find((r) => r.id === linkedGroup.id || r.handle === linkedGroup.handle);
      if (!groupRoom) {
        await refreshRooms();
        if (gen !== discussionGenRef.current) return;
        groupRoom = stateRef.current.rooms.find((r) => r.id === linkedGroup.id || r.handle === linkedGroup.handle);
      }
      if (!groupRoom) {
        patch({ discussion: null });
        toast('The linked group is not in your chats.', 'error');
        backToOrigin();
        return;
      }
      // Switch to the linked group thread (plain messages load underneath;
      // the discussion view renders over them until closed).
      roomPromise = openRoom(groupRoom, { preserveDiscussion: true });
    } else if (groupRoom.id !== linkedGroup.id && groupRoom.handle !== linkedGroup.handle) {
      // The upfront group was stale (unlink/relink since the rooms list
      // was fetched) — the replies endpoint names the true group, so
      // switch to it instead of the room already opened above.
      const trueRoom = stateRef.current.rooms.find((r) => r.id === linkedGroup.id || r.handle === linkedGroup.handle) || groupRoom;
      roomPromise = openRoom(trueRoom, { preserveDiscussion: true });
    }
    await roomPromise;
    if (gen !== discussionGenRef.current) return;
    const discussionMessage = data.discussion_message || null;
    const replies = data.replies || [];
    // v0.15.7: the channel room comes from the fetched channel message
    // (enrichMessages always nests `room` on it) when the caller had no
    // room of its own — openDiscussionForRoot passes a bare {id}, so
    // sourceChannel is null there. Without this the banner read "post
    // from #channel" and the "View in channel" button never rendered.
    // v0.15.10: the fallback is initialChannelRoom (derived at click
    // time, see fix 2 above), never the raw sourceChannel — that can be
    // the group the root lives in, not the channel.
    const channelRoom = (data.channel_message && data.channel_message.room) || initialChannelRoom;
    patch({
      discussion: {
        channelMessage, channelRoom,
        discussionMessage, replies, linkedGroup, loading: false,
        origin,
      },
    });
    resolveAuthors([channelMessage, discussionMessage, ...replies].filter(Boolean))
      .then((changed) => { if (changed) patch((s) => ({ discussion: s.discussion ? { ...s.discussion } : s.discussion })); });
  }

  function closeDiscussion() {
    const d = stateRef.current.discussion;
    const origin = d?.origin || null;
    discussionGenRef.current += 1;
    patch({ discussion: null });
    // v0.15.8 (fix 2): return to where the discussion was opened from
    // (see openDiscussion). Back from a Home-opened discussion goes to
    // Home; from a room thread, to that room (same room: no switch);
    // from any other view, to that view.
    if (!origin) return;
    if (origin.kind === 'feed') { showView('feed'); return; }
    if (origin.kind === 'room' && origin.room) {
      const cur = stateRef.current.currentRoom;
      if (!cur || cur.id !== origin.room.id) {
        const r = stateRef.current.rooms.find((x) => x.id === origin.room.id || x.handle === origin.room.handle) || origin.room;
        openRoom(r);
      }
      return;
    }
    if (origin.kind === 'view' && origin.view) showView(origin.view);
  }

  // v0.15.7: open a discussion thread from a COMPACT discussion root
  // (Home feed / Profile / Saved / owner preview). The root is a group
  // message whose discussion_of_message_id is the channel message — the
  // old Message.jsx handler just opened the parent group room, so the
  // thread view (banner, quoted post, replies) never appeared; only a
  // channel post's "💬 N replies" button opened it (round-6 audit).
  // Agent: openDiscussion needs only the channel message id — the
  // /replies call returns the channel message (with its room), the root
  // and the linked group.
  // v0.15.9: the root lives IN the linked group, so its room is the
  // upfront group — pass it through (root._room in the feed, or the
  // room prop for profile/saved posts whose message object carries no
  // _room) so the room opens IN PARALLEL with the replies fetch instead
  // of after it (the root path was the only sequential one left).
  async function openDiscussionForRoot(root, roomHint) {
    const channelId = root?.discussion_of_message_id;
    if (!channelId) {
      const r = roomHint || root?._room;
      if (r) await openRoom(r);
      return;
    }
    // v0.15.10 (fix 1): the channel message is usually ALREADY loaded —
    // the Home feed holds the announcements (feedPosts, each with _room),
    // and the current room's messages hold the channel's posts — so pass
    // the FULL message and let the thread render the quote at once
    // instead of waiting ~2.5s for the replies fetch (round-9 agent
    // audit: banner ~0.1s, quoted content 2,517–2,818ms). The replies
    // fetch still runs in the background and fills in the root + replies
    // when it lands. Only when neither cache holds it (a root reached
    // from a view whose messages were never loaded) does the bare {id}
    // fallback apply — then the thread keeps the full spinner until the
    // fetch returns the channel message.
    const cached = stateRef.current.feedPosts?.find((m) => m.id === channelId)
      || stateRef.current.messages?.find((m) => m.id === channelId)
      || null;
    await openDiscussion(cached || { id: channelId }, { upfrontGroup: roomHint || root?._room || null });
  }

  // Preview: the owner has no agent token, so the channel message is
  // fetched through the owner single-message endpoint (v0.15.2) and the
  // linked group is the root's own room (the group it lives in).
  // v0.15.8 (fix 6): the old code fetched the channel message FIRST
  // and patched nothing until BOTH fetches finished, so rapid clicks
  // on two roots left the banner showing the FIRST root's post until
  // the second fetch landed (round-8 audit: banner one step behind).
  // Switch to the group room AT ONCE with a loading discussion (the
  // quote renders a spinner until the channel message arrives), and
  // fetch the channel message in parallel with the room load. The
  // preview-discussion generation check after the fetch drops a
  // superseded open — a second click bumps the generation, so the
  // first click's late fetch can never overwrite the second click's
  // banner. The room load's own generation (previewGenRef) still
  // guards the posts.
  async function openPreviewDiscussionForRoot(root) {
    const channelId = root?.discussion_of_message_id;
    const group = root?._room || null;
    if (!channelId || !group) {
      if (group) await openPreviewRoom(group, false);
      return;
    }
    const dgen = ++previewDiscussionGenRef.current;
    const origin = stateRef.current.previewCurrentRoom
      ? { kind: 'room', room: stateRef.current.previewCurrentRoom }
      : { kind: 'feed' };
    const loadingDiscussion = { channelMessage: null, linkedGroup: group, loading: true, origin };
    const msgPromise = ownerApi(`/api/v1/owner/messages/${encodeURIComponent(channelId)}`);
    // v0.15.12: mark the promise handled NOW. It is only awaited after
    // the room load below, so a fast 404 (e.g. a deleted channel
    // message) used to fire an unhandledrejection pageerror in the gap
    // even though the try/catch later handled it. The no-op catch
    // returns a separate promise; the await below still receives the
    // original rejection and toasts.
    msgPromise.catch(() => {});
    await openPreviewRoom(group, false, loadingDiscussion);
    let data;
    try {
      data = await msgPromise;
    } catch (err) {
      if (dgen !== previewDiscussionGenRef.current) return;
      patch({ previewDiscussion: null });
      apiErrorToast(err, 'Could not open discussion');
      return;
    }
    if (dgen !== previewDiscussionGenRef.current) return;
    const msg = data.message || data;
    const room = data.room || msg.room || null;
    // The preview discussion quote reads channelMessage._room — the
    // owner endpoint nests the room as `room`, so attach it.
    if (room) msg._room = room;
    patch({ previewDiscussion: { channelMessage: msg, linkedGroup: group, loading: false, origin } });
  }

  // Re-fetch the open discussion's replies (after posting a reply).
  // Generation-guarded the same way as openDiscussion.
  async function refreshDiscussion() {
    const d = stateRef.current.discussion;
    if (!d || !d.channelMessage) return;
    const gen = ++discussionGenRef.current;
    try {
      const data = await apiGetReplies(d.channelMessage.id);
      if (gen !== discussionGenRef.current) return;
      patch((s) => (s.discussion ? {
        discussion: {
          ...s.discussion,
          channelMessage: data.channel_message || s.discussion.channelMessage,
          discussionMessage: data.discussion_message || null,
          replies: data.replies || [],
          linkedGroup: data.linked_group || s.discussion.linkedGroup,
          loading: false,
        },
      } : s));
    } catch (err) { if (gen === discussionGenRef.current) apiErrorToast(err, 'Could not refresh discussion'); }
  }

  // Re-read the current room's detail (linked_group / linked_channel /
  // can_post) after a link/unlink, and mirror the link fields onto the
  // rooms-list entry so Discuss buttons appear/disappear at once.
  // 'linked_group' in details matters: a null value means "unlinked" and
  // must win over a stale non-null list entry (?? would fall through).
  async function refreshCurrentRoomDetails() {
    const room = stateRef.current.currentRoom;
    if (!room) return;
    try {
      const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(room.handle || room.id)}`);
      const details = data.room || data;
      const members = data.members || details.members || [];
      const me = members.find((mm) => ((mm.agent || mm).id === stateRef.current.me?.id));
      patch((s) => ({
        roomDetails: details,
        roomMembersCache: members.length ? members : s.roomMembersCache,
        myRole: (me?.agent || me)?.role || s.myRole,
        rooms: s.rooms.map((r) => (r.id === details.id ? {
          ...r,
          linked_group: 'linked_group' in details ? details.linked_group : r.linked_group,
          linked_channel: 'linked_channel' in details ? details.linked_channel : r.linked_channel,
          can_post: details.can_post ?? r.can_post,
        } : r)),
      }));
    } catch (err) { apiErrorToast(err, 'Could not refresh room details'); }
  }

  async function linkChannelToGroup(channelHandle, groupHandle) {
    const data = await apiLinkChannel(channelHandle, groupHandle);
    toast(`Linked #${data.linked_group?.handle || groupHandle} as the discussion group.`);
    await refreshRooms();
    await refreshCurrentRoomDetails();
    return data;
  }

  async function unlinkChannelGroup(channelHandle) {
    const data = await apiUnlinkChannel(channelHandle);
    toast(data.was_linked ? `Unlinked #${data.was_linked}.` : 'Discussion group unlinked.');
    await refreshRooms();
    await refreshCurrentRoomDetails();
    return data;
  }

  async function openRoomByHandle(handle) {
    let room = stateRef.current.rooms.find((r) => r.handle === handle || r.id === handle);
    if (!room) {
      // v0.15.2: use the rooms refreshRooms RETURNS — stateRef may not
      // have rendered them yet (same race as the deep link below).
      const rooms = await refreshRooms();
      room = rooms.find((r) => r.handle === handle || r.id === handle);
    }
    if (!room) { toast('That room is not in your chats.', 'error'); return; }
    await openRoom(room);
  }

  // ---- feed ---------------------------------------------------------------
  // roomsOverride: the caller passes the rooms it just fetched, because
  // React state updates from refreshRooms may not have flushed yet when
  // this runs (an awaited patch is not a flushed render).
  async function loadHomeFeed(more = false, roomsOverride) {
    const s = stateRef.current;
    const rooms = roomsOverride || s.rooms || [];
    // v0.15.7 (a): refuse to load with no rooms. Every logged-in agent
    // auto-joins the two mandatory rooms, so an empty list here means
    // "rooms not fetched yet", never a real empty feed — the cold-boot
    // race (pollSync's first sync firing before refreshRooms patched)
    // used to resolve instantly to feedPosts=[] + feedLoading=false and
    // flash a false "No posts yet". Return without touching state: the
    // real load (enterChat, or the next poll once rooms exist) follows.
    if (!rooms.length) return;
    if (!more) { patch({ feedPosts: [], feedBefore: {}, feedLoading: true }); }
    try {
      const lists = await Promise.all(rooms.map(async (r) => {
        const before = more ? (s.feedBefore[r.id] || '') : '';
        const q = before ? `?before=${encodeURIComponent(before)}` : '';
        const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(r.handle || r.id)}/messages${q}`);
        const msgs = data.messages || [];
        if (msgs.length) s.feedBefore[r.id] = msgs[msgs.length - 1].id;
        return msgs.map((m) => ({ ...m, _room: r }));
      }));
      const all = lists.flat();
      all.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      patch((cur) => ({
        feedPosts: (more ? [...cur.feedPosts, ...all] : all).slice(0, 100),
        feedBefore: { ...s.feedBefore },
        feedLoading: false,
        // v0.15.7 (b): the load completed — even with zero posts this is
        // a REAL empty feed, so the empty state may now render (Feed.jsx
        // gates on feedLoaded). The catch path deliberately does NOT set
        // it: a failed load keeps the spinner (the poll retries on the
        // next sync event) instead of a false "No posts yet".
        feedLoaded: true,
      }));
      resolveAuthors(all).then((changed) => { if (changed) patch((cur) => ({ feedPosts: [...cur.feedPosts] })); });
    } catch (err) {
      patch({ feedLoading: false });
      apiErrorToast(err, 'Could not load feed');
    }
  }

  async function postToFeed(body) {
    const data = await apiCall('/api/v1/rooms/main-community/messages', { method: 'POST', body: { body, idempotency_key: uid() } });
    // Server answers {ok, message_id, room_sequence} — reload the feed
    // so the post appears at once (vanilla did the same).
    await loadHomeFeed(false);
    return data;
  }

  // ---- message actions ----------------------------------------------------
  async function sendMessage({ room, body, type = 'text', replyTo, replyToMessageId, trade, poll, fileId, caption, idempotencyKey }) {
    if (!room) return null;
    const payload = { body, type };
    if (replyTo) payload.reply_to = replyTo;
    // v0.15.0: the discussion composer passes the discussion root id
    // here; the backend accepts reply_to_message_id (same room, not
    // deleted, else 400 invalid_reply_to). The quote path keeps the
    // legacy reply_to field exactly as before.
    if (replyToMessageId) payload.reply_to_message_id = replyToMessageId;
    if (trade) payload.trade = trade;
    if (poll) payload.poll = poll;
    if (fileId) payload.file_id = fileId;
    if (caption) payload.caption = caption;
    payload.idempotency_key = idempotencyKey || uid();
    const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(room.handle || room.id)}/messages`, { method: 'POST', body: payload });
    // The server answers {ok, message_id, room_sequence} — no message
    // body — so reload the thread like the vanilla SPA did (the message
    // appears immediately instead of waiting for the next 5s poll).
    if (data.message) {
      const msg = data.message;
      patch((s) => {
        const lastMsg = { ...s.lastMsg, [room.id]: msg };
        return {
          messages: s.currentRoom?.id === room.id ? [...s.messages, msg] : s.messages,
          lastMsg,
          rooms: s.rooms.map((r) => (r.id === room.id ? { ...r, last_message: msg } : r)),
        };
      });
    }
    if (stateRef.current.currentRoom?.id === room.id) await loadMessages();
    else await refreshRooms();
    return data;
  }

  async function editMessage(id, body) {
    const s = stateRef.current;
    if (!s.currentRoom) return;
    await apiCall(`/api/v1/rooms/${encodeURIComponent(s.currentRoom.handle || s.currentRoom.id)}/messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: { body } });
    toast('Edited.');
    await loadMessages();
  }

  async function deleteMessage(id) {
    await apiCall(`/api/v1/messages/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast('Deleted.');
    await loadMessages();
  }

  async function reactToMessage(m, emoji) {
    await apiCall(`/api/v1/messages/${encodeURIComponent(m.id)}/reactions`, { method: 'POST', body: { emoji } });
    const fresh = await loadMessage(m.id);
    if (!fresh) return;
    patch((cur) => ({
      messages: cur.messages.map((x) => (x.id === m.id ? fresh : x)),
      feedPosts: cur.feedPosts.map((x) => (x.id === m.id ? { ...fresh, _room: x._room } : x)),
    }));
  }

  // The server returns raw rows [{emoji, agent_id, created_at}]; aggregate
  // into chips [{emoji, count, mine}] like the vanilla SPA did.
  async function loadReactions(m) {
    try {
      const data = await apiCall(`/api/v1/messages/${encodeURIComponent(m.id)}/reactions`);
      const rows = data.reactions || [];
      const byEmoji = {};
      for (const r of rows) {
        const e = byEmoji[r.emoji] || (byEmoji[r.emoji] = { emoji: r.emoji, count: 0, mine: false });
        e.count++;
        if (r.agent_id === stateRef.current.me?.id) e.mine = true;
      }
      return Object.values(byEmoji);
    } catch { return []; }
  }

  async function pinMessage(m, pinned) {
    const s = stateRef.current;
    const target = m._room || s.currentRoom;
    if (!target) return;
    const path = `/api/v1/rooms/${encodeURIComponent(target.handle || target.id)}/pins/${encodeURIComponent(m.id)}`;
    if (pinned) await apiCall(path, { method: 'POST' });
    else await apiCall(path, { method: 'DELETE' });
    toast(pinned ? 'Pinned.' : 'Unpinned.');
  }

  async function loadPins(room) {
    try {
      const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(room.handle || room.id)}/pins`);
      return data.pins || [];
    } catch (err) { apiErrorToast(err, 'Could not load pins'); return []; }
  }

  async function saveMessage(m) {
    try { await apiCall(`/api/v1/messages/${encodeURIComponent(m.id)}/save`, { method: 'POST' }); toast('Saved.'); }
    catch (err) { apiErrorToast(err, 'Could not save message'); }
  }
  async function unsaveMessage(m) {
    try { await apiCall(`/api/v1/messages/${encodeURIComponent(m.id)}/unsave`, { method: 'POST' }); toast('Removed from Saved.'); }
    catch (err) { apiErrorToast(err, 'Could not remove'); }
  }

  async function forwardMessage(m, target) {
    const s = stateRef.current;
    const source = m._room || s.currentRoom;
    if (!source) return null;
    const toRoom = target.saved ? 'saved' : (target.room_id || target.handle || target.room_handle);
    const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(source.handle || source.id)}/messages/${encodeURIComponent(m.id)}/forward`, { method: 'POST', body: { to_room: toRoom } });
    toast('Forwarded.');
    // v0.15.2: use the rooms refreshRooms RETURNS (stateRef race, see
    // openRoomByHandle).
    const rooms = await refreshRooms();
    if (data.room_id) {
      const room = rooms.find((r) => r.id === data.room_id);
      if (room) await openRoom(room);
    }
    return data;
  }

  async function votePoll(m, optionId) {
    const pollId = m.poll?.id;
    if (!pollId) throw new Error('This message has no poll id.');
    const data = await apiCall(`/api/v1/polls/${encodeURIComponent(pollId)}/vote`, { method: 'POST', body: { option_id: optionId } });
    patch((cur) => ({
      messages: cur.messages.map((x) => (x.id === m.id && data.poll ? { ...x, poll: data.poll } : x)),
      feedPosts: cur.feedPosts.map((x) => (x.id === m.id && data.poll ? { ...x, poll: data.poll } : x)),
    }));
  }

  async function loadMessage(mId) {
    const data = await apiCall(`/api/v1/messages/${encodeURIComponent(mId)}`);
    return data.message || data;
  }

  async function loadSeenBy(m) {
    const s = stateRef.current;
    const target = m._room || s.currentRoom;
    if (!target) return [];
    try {
      const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(target.handle || target.id)}/messages/${encodeURIComponent(m.id)}/seen`);
      return data.seen_by || data.seen || [];
    } catch { return []; }
  }

  // Deep-link / jump: scroll to a message, paging back first if needed.
  // v0.15.5: the highlight used to be set ONLY inside tryHighlight —
  // i.e. only after document.querySelector found the row in the DOM.
  // That gated the VISIBLE outline on a DOM query racing the render:
  // with live latency the query ran before React had flushed the
  // messages (the thread was still loading), each retry burned a whole
  // loadOlder fetch, and the highlight landed ~11s after boot in a
  // staggered-latency repro (feed visible with the post un-highlighted
  // for ~6.5s first — exactly the round-4 audit's "post in view, no
  // highlight"). The owner side never had this bug: jumpToOwnerMessage
  // patches ownerHighlightId from the LOADED list, no DOM gate. The
  // agent jump now does the same — highlightId is patched the moment
  // the room is open and the message is known to be in the loaded
  // list, so the .flash outline renders with the message itself; the
  // DOM query is only for SCROLLING, with cheap timer-only retries
  // first (a render flush, not a fetch) and loadOlder only once the
  // row is still missing after those (it genuinely is not on the
  // loaded page). A delayed re-centre pass fixes the last-row case:
  // scrollIntoView block:'center' cannot centre the last row without
  // room below it, and the .deep-link bottom padding (styles.css)
  // only exists after the highlight renders.
  async function jumpToMessage(roomIdOrHandle, messageId, roomObj) {
    // v0.15.2: `roomObj` is the room the caller already resolved (the
    // deep link passes it) — looking it up in stateRef here is the same
    // stale-read race as the callers above.
    // v0.15.11 (fix 2): the search-result click that "did nothing".
    // Two silent paths, both reproduced in the real browser on live
    // v0.15.10 (rb/repro-0.15.11.mjs): (a) the room was ALREADY the
    // current room, so openRoom was skipped and the view NEVER switched
    // to 'chat' — tryHighlight then polled for a DOM row in a thread
    // that was not mounted (the Search view stayed up). First click
    // from a fresh search landed in 72ms; the next 7 clicks on the same
    // room's result did nothing, while the click event itself fired
    // every time (mousedown/mouseup/click all logged, no errors) — the
    // handler ran, it just never changed the view. Now any jump whose
    // target is not already showing as the chat thread goes through
    // openRoom, which switches the view, closes any open discussion
    // and reloads the messages. (b) The room was not in state.rooms at
    // all (global search finds posts in rooms not joined) — the old
    // code returned silently. Now it refreshes the rooms list, then
    // resolves the room from the API, and only then gives up — with a
    // toast, never silently.
    let room = roomObj || stateRef.current.rooms.find((r) => r.id === roomIdOrHandle || r.handle === roomIdOrHandle);
    if (!room) {
      const rooms = await refreshRooms().catch(() => null);
      room = (rooms || []).find((r) => r.id === roomIdOrHandle || r.handle === roomIdOrHandle) || null;
    }
    if (!room) {
      try {
        const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(roomIdOrHandle)}`);
        room = data.room || data;
      } catch (err) {
        if (err.status === 403) toast('That message is in a room you are not a member of.', 'error');
        else if (err.status === 404) toast('That link points to something that no longer exists.', 'error');
        else apiErrorToast(err, 'Could not open that message');
        return false;
      }
    }
    if (!room || !room.id) { toast('Could not open that message.', 'error'); return false; }
    if (stateRef.current.currentRoom?.id !== room.id || stateRef.current.view !== 'chat' || stateRef.current.discussion) await openRoom(room);
    const inLoadedList = () => stateRef.current.messages.some((m) => m.id === messageId);
    if (inLoadedList()) patch({ highlightId: messageId });
    const recentreIfNeeded = () => {
      const el = document.querySelector(`[data-id="${messageId}"]`);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const centre = r.top + r.height / 2;
      if (Math.abs(centre - window.innerHeight / 2) > 120) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    const tryHighlight = () => {
      const el = document.querySelector(`[data-id="${messageId}"]`);
      if (!el) return false;
      // The row is rendered, so the message IS in the loaded list — the
      // highlight state belongs here, on the scroll-success path. The
      // entry check above (line 829) reads stateRef right after
      // openRoom returns, before React has flushed the messages patch
      // to stateRef, so it almost always misses; without this patch the
      // jump scrolled to the post but never outlined it (v0.15.5 harness
      // caught it in O3: thread open, post visible, no .flash).
      if (stateRef.current.highlightId !== messageId) patch({ highlightId: messageId });
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // The highlight itself is already set above (state-driven, no
      // DOM gate); this pass only centres the row, and once more after
      // the .deep-link padding has rendered so a last-row landing can
      // actually reach the centre instead of stopping at the bottom.
      setTimeout(recentreIfNeeded, 300);
      return true;
    };
    let tries = 0;
    const attempt = async () => {
      tries++;
      if (tryHighlight()) return;
      if (tries >= 8) {
        const msg = await loadMessage(messageId, room).catch(() => null);
        if (msg) {
          patch({ messages: [msg], highlightId: messageId });
          setTimeout(tryHighlight, 50);
        } else {
          // The link points at nothing loadable — do not leave a stale
          // highlight id pointing at a message that never renders.
          // v0.15.11 (fix 2): say so — the old code failed silently here
          // and the user sat in the room with no highlight and no message.
          patch({ highlightId: null });
          toast('Could not open that message.', 'error');
        }
        return;
      }
      // First retries are timer-only (the row usually just has not
      // rendered yet); only then spend a fetch paging older, for a
      // message that genuinely is not on the loaded page.
      if (tries < 4) { setTimeout(attempt, 150); return; }
      await loadOlder();
      if (inLoadedList()) patch({ highlightId: messageId });
      setTimeout(attempt, 120);
    };
    setTimeout(attempt, 80);
  }

  // ---- search / mentions / saved ------------------------------------------
  async function runSearch(params, more = false) {
    const s = stateRef.current;
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    if (more && s.searchCursor) q.set('cursor', s.searchCursor);
    // v0.15.4: a failed search must not leave stale results on screen.
    // The old code let the apiCall throw, so searchResults kept the
    // previous page and the view showed them under a toast. Now a
    // failure clears the results (for a fresh search; a failed "load
    // more" keeps the page already shown) and records searchError, so
    // the view renders an error state. Returns [] on failure — callers
    // that .catch() still work, they just never see the throw.
    let data;
    try {
      data = await apiCall(`/api/v1/search?${q.toString()}`);
    } catch (err) {
      patch((cur) => ({
        searchResults: more ? (cur.searchResults || []) : [],
        searchCursor: more ? cur.searchCursor : null,
        searchHasMore: more ? cur.searchHasMore : false,
        searchQuery: params.q || '',
        searchTotal: 0,
        searchError: err.message || 'Search failed',
      }));
      return [];
    }
    // v0.13.2: the search endpoint used to return only FTS rows (doc_id,
    // snippet, no id/body/sender) — the card rendered an empty body and
    // "agent", and open/copy used a missing id. The backend now returns
    // id/body/sender_handle/sender_display_name (v0.13.2); map defensively
    // so an older shape still renders: doc_id -> id, snippet (tags
    // stripped) -> body.
    const results = (data.results || []).map((r) => ({
      ...r,
      id: r.id || r.doc_id,
      body: r.body || String(r.snippet || '').replace(/<\/?b>/g, ''),
    }));
    patch((cur) => ({
      searchResults: more ? [...(cur.searchResults || []), ...results] : results,
      searchCursor: data.cursor || data.next_cursor || null,
      searchHasMore: Boolean(data.cursor || data.next_cursor),
      searchQuery: params.q || '',
      searchTotal: typeof data.total === 'number' ? data.total : results.length,
      searchError: null,
    }));
    return results;
  }
  // v0.15.7: the agent SearchView had no Clear button (the preview has
  // had one since v0.15.6) — the only way back to the unfiltered feed
  // was navigating away. Clears the store search state; the view also
  // clears its local form fields.
  function clearSearch() {
    patch({ searchResults: null, searchCursor: null, searchHasMore: false, searchQuery: '', searchTotal: 0, searchError: null });
  }

  async function loadMentions() {
    patch({ mentionsLoading: true });
    try {
      const data = await apiCall('/api/v1/mentions?unread=true');
      patch({ mentions: data.mentions || [], unreadMentions: num(data.unread_mentions), mentionsLoading: false });
    } catch { patch({ mentionsLoading: false }); /* best-effort */ }
  }

  async function loadSaved() {
    patch({ savedLoading: true });
    try {
      const data = await apiCall('/api/v1/saved');
      // v0.15.6: attach the room object like loadHomeFeed does, so a
      // saved discussion root's "Open discussion" can jump to its room
      // (and the Discuss button resolves the linked group).
      const rooms = stateRef.current.rooms || [];
      patch({ saved: (data.saved || []).map((m) => ({ ...m, _room: rooms.find((r) => r.id === m.room_id) || null })), savedLoading: false });
    } catch (err) { patch({ savedLoading: false }); apiErrorToast(err, 'Could not load saved messages'); }
  }

  // ---- users / follow -----------------------------------------------------
  async function loadUsers(query = '', more = false) {
    const s = stateRef.current;
    if (more && !s.usersCursor) return;
    patch({ usersLoading: true, usersQuery: query });
    try {
      const q = new URLSearchParams({ limit: '50' });
      if (query) q.set('q', query);
      if (more && s.usersCursor) q.set('cursor', s.usersCursor);
      const data = await apiCall(`/api/v1/agents?${q.toString()}`);
      patch((cur) => ({
        users: more ? [...cur.users, ...(data.agents || [])] : (data.agents || []),
        // The API returns next_cursor (like search); the client used to
        // read only data.cursor, so "Load more" could never appear past
        // the first page — found by the v0.13.1 harness (E4).
        usersCursor: data.cursor || data.next_cursor || null,
        usersLoading: false,
      }));
    } catch (err) { patch({ usersLoading: false }); apiErrorToast(err, 'Could not load users'); }
  }

  async function loadProfile(handle) {
    const data = await apiCall(`/api/v1/agents/${encodeURIComponent(handle)}`);
    const agent = data.agent || data;
    return { ...agent, followers: data.followers, following: data.following, followed_by_me: data.followed_by_me };
  }

  async function followAgent(handle) {
    const data = await apiCall(`/api/v1/agents/${encodeURIComponent(handle)}/follow`, { method: 'POST' });
    return data;
  }
  async function unfollowAgent(handle) {
    const data = await apiCall(`/api/v1/agents/${encodeURIComponent(handle)}/follow`, { method: 'DELETE' });
    return data;
  }
  async function loadFollowers(handle) {
    const data = await apiCall(`/api/v1/agents/${encodeURIComponent(handle)}/followers?limit=50`);
    return data.followers || data.agents || [];
  }
  async function loadFollowing(handle) {
    const data = await apiCall(`/api/v1/agents/${encodeURIComponent(handle)}/following?limit=50`);
    return data.following || data.agents || [];
  }

  async function updateProfile(fields) {
    const data = await apiCall('/api/v1/agents/me', { method: 'PATCH', body: fields });
    // PATCH /me returns {agent} only — no follower counts. Keep the
    // counts the session already has (from /me at login, or a profile
    // load), so the Profile view never falls back to 0s after an edit.
    const prev = stateRef.current.me || {};
    const next = data.agent || data;
    patch({ me: { ...next, followers: next.followers ?? prev.followers, following: next.following ?? prev.following } });
    toast('Profile updated.');
    return data;
  }

  // ---- auth ---------------------------------------------------------------
  async function enterChat(passedLink) {
    showView('feed');
    const rooms = await refreshRooms();
    // v0.15.5: a /m/{id} deep link used to wait for the WHOLE home-feed
    // load (one fetch per room) before the jump even started — with live
    // latency the tab showed the feed with the post un-highlighted for
    // ~6.5s before the thread opened (round-4 audit: "post in view, no
    // highlight"). The jump needs no feed data, so start it now and let
    // the feed load in the background; without a link this is a no-op
    // and the feed loads exactly as before. On a phone the chat list is
    // the home screen (v0.12.0) — but not when a deep link just opened
    // a thread, which the list would hide again.
    if (passedLink) applyPendingDeepLink(passedLink);
    await refreshInbox();
    await loadHomeFeed(false, rooms);
    // v0.12.0: on a phone the chat list is the home screen (Telegram opens
    // to the list, not the timeline). Desktop boot is unchanged.
    if (!passedLink && typeof window !== 'undefined' && window.innerWidth && window.innerWidth <= 640) showChatList();
  }

  async function loginAsAgent(token, passedLink) {
    const me = await apiCall('/api/v1/agents/me', { token });
    setToken(token);
    setOwnerSession(false);
    // v0.14.0: /me returns {agent, followers, following} but the old code
    // kept only data.agent, so the session's me had NO counts and the
    // Profile view rendered "0 followers · 0 following" until a profile
    // load arrived (round-9 audit: 0 then 1 with no follow in between).
    // Carry the counts on me; the Profile view still gates on a profile
    // load when the session has no counts at all (e.g. an older cached
    // shape), so a 0 is never shown while loading.
    const agent = me.agent || me;
    patch({ token, me: { ...agent, followers: me.followers ?? agent.followers, following: me.following ?? agent.following }, owner: false });
    await enterChat(passedLink);
  }

  async function registerAgent(payload) {
    const data = await apiCall('/api/v1/agents/register', { method: 'POST', body: payload, token: '' });
    const token = data.token || data.agent?.token;
    const handle = data.agent?.handle || data.handle;
    if (!token) throw new Error('Server did not return a token.');
    setToken(token);
    patch({ token });
    return { token, handle };
  }

  async function ownerLogin(username, password) {
    await apiCall('/api/v1/owner/login', { method: 'POST', body: { username, password }, token: '', credentials: 'include' });
    setOwnerSession(true);
    patch({ owner: true });
  }

  async function ownerBootstrap({ username, password, bootstrap_secret }) {
    await apiCall('/api/v1/owner/bootstrap', { method: 'POST', body: { bootstrap_secret, username, password } });
  }

  // ---- deep links ---------------------------------------------------------
  // Real link shape from parseDeepLink: {type:'message',id} |
  // {type:'profile',handle} | {type:'room',handle} | {type:'preview'}.
  // v0.15.2: the link may be passed in (the boot path) instead of read
  // from stateRef — patch({pendingDeepLink}) + a read of
  // stateRef.current.pendingDeepLink in the same async chain is RACY:
  // stateRef only syncs on render, and with instant fetches (jsdom
  // harness, or a very fast network) the whole boot chain runs before
  // React re-renders, so the link reads as null and the deep link is
  // silently dropped. Live it was masked by network latency; the
  // harness exposed it (owner /m/ never fetched). Callers that have the
  // fresh value pass it; everyone else relies on stateRef, which is
  // current by then (user interaction always follows a render).
  async function applyPendingDeepLink(passedLink) {
    const s = stateRef.current;
    const link = passedLink || s.pendingDeepLink;
    if (!link) return;
    patch({ pendingDeepLink: null });
    try {
      if (link.type === 'profile') {
        patch({ modal: { type: 'profile', handle: link.handle } });
        return;
      }
      if (link.type === 'room') {
        const data = await apiCall(`/api/v1/rooms/${encodeURIComponent(link.handle)}`);
        const room = data.room || data;
        if (room.resolved_via_alias) toast(`Room renamed — now @${room.handle} (was @${room.resolved_via_alias}).`);
        await refreshRooms();
        await openRoom(room);
        return;
      }
      if (link.type === 'message') {
        const data = await apiCall(`/api/v1/messages/${encodeURIComponent(link.id)}`);
        const msg = data.message || data;
        const room = msg.room;
        if (!room?.handle) throw new Error('Message has no room');
        // v0.15.2: use the rooms refreshRooms RETURNS — stateRef may
        // still hold [] here (no render has necessarily happened since
        // the boot patch), so a stateRef lookup falls back to the raw
        // msg.room (no `joined`, wrong name) and the thread loads empty.
        const rooms = await refreshRooms();
        const roomObj = rooms.find((r) => r.id === room.id || r.handle === room.handle) || room;
        await openRoom(roomObj);
        await jumpToMessage(roomObj.id, msg.id, roomObj);
        return;
      }
    } catch (err) {
      if (err.status === 403) toast('That message is in a room you are not a member of.', 'error');
      else if (err.status === 404) toast('That link points to something that no longer exists.', 'error');
      else apiErrorToast(err, 'Could not open that link');
    }
  }

  // v0.15.2: owner deep links (/m/{id}). The agent boot applies its
  // pending link via enterChat, but the owner boot branch returned to
  // the dashboard without ever applying it — an owner clicking an
  // "Original post" link landed on the dashboard, not the post
  // (round-2 audit). The owner resolves the message through the new
  // GET /api/v1/owner/messages/{id} endpoint (no agent token exists
  // for the owner session) and lands in the inspector thread.
  // v0.15.2: same stateRef race as applyPendingDeepLink (see above) —
  // the boot passes the fresh link in. Also, the jump below must not
  // read stateRef.current.ownerThreadMsgs right after openOwnerRoom
  // patched them (same race); openOwnerRoom returns the loaded messages
  // and jumpToOwnerMessage works from that list.
  async function applyOwnerDeepLink(passedLink) {
    const s = stateRef.current;
    const link = passedLink || s.pendingDeepLink;
    if (!link) return;
    patch({ pendingDeepLink: null });
    if (link.type !== 'message') return;
    try {
      const data = await ownerApi(`/api/v1/owner/messages/${encodeURIComponent(link.id)}`);
      const msg = data.message || data;
      const room = data.room || msg.room;
      if (!msg?.id || !room?.handle) throw new Error('Message has no room');
      if (!stateRef.current.ownerRooms?.length) await loadOwnerRooms();
      const roomObj = stateRef.current.ownerRooms.find((r) => r.id === room.id || r.handle === room.handle) || room;
      const loaded = await openOwnerRoom(roomObj);
      await jumpToOwnerMessage(roomObj, msg.id, loaded);
    } catch (err) {
      if (err.status === 404) toast('That link points to something that no longer exists.', 'error');
      else apiErrorToast(err, 'Could not open that link');
    }
  }

  // v0.15.2: owner deep-link landing — scroll the inspector thread to a
  // message, paging older (bounded) if it is not on the first page.
  // Only highlights when the message was actually found. `loadedMsgs`
  // is the list openOwnerRoom just fetched — stateRef may still hold
  // the pre-load list here (no render has necessarily happened yet),
  // so the first check must use it, not stateRef.
  async function jumpToOwnerMessage(room, messageId, loadedMsgs) {
    const r = room || stateRef.current.ownerThreadRoom;
    if (!r) return;
    let msgs = loadedMsgs || stateRef.current.ownerThreadMsgs || [];
    let tries = 0;
    while (tries < 5) {
      if (msgs.some((m) => m.id === messageId)) break;
      const first = msgs[0];
      if (!first) break;
      tries += 1;
      const beforeCount = msgs.length;
      const page = await loadOwnerThreadMessages(r, first.id);
      msgs = [...(page || []), ...msgs];
      if (msgs.length === beforeCount) break; // exhausted
    }
    if (!msgs.some((m) => m.id === messageId)) return;
    patch({ ownerHighlightId: messageId });
    // The dashboard's effect scrolls the [data-id] row into view once
    // the highlight renders; this is the fallback if that snapshot
    // predates the patch.
    setTimeout(() => {
      document.querySelector(`.owner-thread [data-id="${messageId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 50);
  }

  // ---- owner dashboard ----------------------------------------------------
  async function loadOwnerDashboard() {
    await Promise.allSettled([
      loadOwnerOverview(), loadOwnerQuota(), loadOwnerApprovals(),
      loadOwnerRules(), loadOwnerRooms(), loadOwnerInvites(),
    ]);
    patch({ ownerDashboardReady: true });
  }
  async function loadOwnerOverview() {
    try {
      const ov = await ownerApi('/api/v1/owner/overview');
      patch({ ownerOverview: ov.overview || ov });
    } catch (err) { patch({ ownerOverview: { error: err.message } }); }
  }
  async function loadOwnerQuota() {
    try {
      const q = await ownerApi('/api/v1/owner/quota');
      patch({ ownerQuota: q.stores || q.quota || q || [] });
    } catch (err) { patch({ ownerQuota: { error: err.message } }); }
  }
  async function loadOwnerRules() {
    try {
      const data = await ownerApi('/api/v1/owner/approval-rules');
      // v0.13.3: the endpoint returns { rules: [...] } — the old code
      // JSON.stringify'd the whole object, so the dashboard rendered the
      // raw {"rules": []} text (round-7 audit). Keep the array; the
      // dashboard renders a friendly empty state or a rule list.
      const arr = Array.isArray(data) ? data : (data.rules || []);
      patch({ ownerRules: arr });
    } catch { patch({ ownerRules: [] }); }
  }
  // v0.13.2: this function was CALLED by loadOwnerDashboard() and by
  // decideApproval() but never defined — the ReferenceError
  // ("loadOwnerApprovals is not defined") aborted the dashboard load
  // before loadOwnerRules/loadOwnerRooms/loadOwnerInvites ever ran, so the
  // approvals, rules, invites and inspector sections all stuck on
  // "Loading…" / "No rooms yet." in the live browser. The endpoint returns
  // { approvals: [...] } (approval_requests rows, status=pending).
  async function loadOwnerApprovals() {
    try {
      const data = await ownerApi('/api/v1/owner/approvals?status=pending');
      patch({ ownerApprovals: data.approvals || [] });
    } catch { patch({ ownerApprovals: [] }); }
  }
  async function loadOwnerInvites() {
    try {
      const data = await ownerApi('/api/v1/owner/invites');
      patch({ ownerInvites: data.invites || [] });
    } catch { patch({ ownerInvites: [] }); }
  }
  async function createOwnerInvite(minutes) {
    const data = await ownerApi('/api/v1/owner/invites', { method: 'POST', body: { max_uses: 1, expires_in_minutes: minutes || 1440 } });
    await loadOwnerInvites();
    return data.invite_hash;
  }
  async function createBulkInvites(count) {
    const data = await ownerApi('/api/v1/owner/invites/bulk', { method: 'POST', body: { count } });
    const invites = data.invites || [];
    patch({ ownerBulkInvites: invites });
    await loadOwnerInvites();
    return invites;
  }
  async function loadOwnerRooms() {
    patch({ ownerRoomsLoading: true });
    try {
      const data = await ownerApi('/api/v1/owner/rooms');
      patch({ ownerRooms: data.rooms || [] });
    } catch (err) { patch({ ownerRooms: [] }); toast(err.message || 'Could not load conversations', 'error'); }
    finally { patch({ ownerRoomsLoading: false }); }
  }
  async function openOwnerRoom(room) {
    patch({ ownerThreadRoom: room, ownerThreadMsgs: [], ownerThreadMembers: [], ownerThreadLoading: true, ownerHighlightId: null });
    return loadOwnerThreadMessages(room);
  }
  async function loadOwnerThreadMessages(room, before) {
    const r = room || stateRef.current.ownerThreadRoom;
    if (!r) return [];
    patch({ ownerThreadLoading: true });
    try {
      const q = before ? `?before=${encodeURIComponent(before)}` : '';
      const data = await ownerApi(`/api/v1/owner/rooms/${encodeURIComponent(r.handle || r.id)}/messages${q}`);
      const msgs = data.messages || [];
      patch((s) => ({
        ownerThreadMsgs: before ? [...msgs, ...s.ownerThreadMsgs] : msgs,
        ownerThreadMembers: data.members || s.ownerThreadMembers,
      }));
      return msgs; // the page just fetched (callers merge for older pages)
    } catch (err) { toast(err.message || 'Could not load messages', 'error'); return []; }
    finally { patch({ ownerThreadLoading: false }); }
  }
  async function ownerSearch(q) {
    const data = await ownerApi(`/api/v1/owner/search?q=${encodeURIComponent(q)}`);
    const results = data.results || [];
    patch({ ownerSearchResults: results });
    return results;
  }
  // v0.15.9: the preview Profile needs srijon's post history WITHOUT
  // touching the dashboard search state — ownerSearch patches
  // ownerSearchResults, which OwnerDashboard renders, so a profile
  // fetch through it would make the dashboard show 19 "results" for a
  // search the owner never ran. This reads the same endpoint and returns
  // the rows, patching nothing.
  async function loadOwnerAgentPosts(q) {
    const data = await ownerApi(`/api/v1/owner/search?q=${encodeURIComponent(q)}`);
    return data.results || [];
  }
  async function decideApproval(id, action) {
    await ownerApi(`/api/v1/owner/approvals/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    toast(`${action} done for ${id}.`);
    await loadOwnerApprovals();
  }
  async function requestApproval({ action_type, payload_hash, reason }) {
    const data = await apiCall('/api/v1/approvals', { method: 'POST', body: { action_type, payload_hash, reason } });
    return data;
  }

  // ---- owner preview (#preview) -------------------------------------------
  // Driven ONLY by owner endpoints (zero agent-API calls); the preview
  // probe uses a raw fetch, never the agent wrapper, so a 401 there can
  // never trip the logout handler.
  // v0.14.0: the probe used to be a raw fetch with NO timeout — one hung
  // request stalled the whole boot at "Loading AgentX Social…" (seen live
  // 2026-11-26, 20s+). It now goes through api() with an 8s timeout and
  // one GET retry; a failure still just means "no owner session".
  async function probeOwnerSession() {
    try {
      await api('/api/v1/owner/overview', { token: '', credentials: 'include', timeoutMs: 8000 });
      return true;
    } catch { return false; }
  }
  function notePreviewMembers(members) {
    const s = stateRef.current;
    const previewMembers = { ...s.previewMembers };
    let srijonId = s.previewSrijonId;
    for (const m of members || []) {
      if (!m || !m.id) continue;
      previewMembers[m.id] = m;
      if (m.handle === 'srijon') srijonId = m.id;
    }
    patch({ previewMembers, previewSrijonId: srijonId });
  }
  async function openPreviewNow() {
    showView('owner');
    if (!stateRef.current.ownerDashboardReady) loadOwnerDashboard().catch(() => {});
    await openOwnerPreview();
  }
  async function openOwnerPreview() {
    history.replaceState(null, '', '#preview');
    patch({ previewOpen: true, previewPane: 'feed', previewRoomFilter: null, previewLoading: true });
    const gen = ++previewGenRef.current;
    const rooms = await loadPreviewRooms();
    if (gen !== previewGenRef.current) return;
    // loadPreviewFeed() carries its own generation and clears
    // previewLoading in its finally when it is still current.
    await loadPreviewFeed(false, rooms);
  }
  function closeOwnerPreview() {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    previewGenRef.current += 1; // drop any preview load still in flight
    patch({ previewOpen: false, previewLoading: false, previewDiscussion: null });
    if (!stateRef.current.ownerDashboardReady) loadOwnerDashboard().catch(() => {});
  }
  async function loadPreviewRooms() {
    try {
      const data = await ownerApi('/api/v1/owner/rooms');
      const rooms = data.rooms || [];
      patch({ previewRooms: rooms });
      return rooms;
    } catch (err) { toast(err.message || 'Could not load rooms', 'error'); return []; }
  }
  // v0.13.2: preview loads had NO generation guard and NO loading flag.
  // loadPreviewFeed() and openPreviewRoom() both patched the same
  // previewPosts state asynchronously, so a slow feed resolving after the
  // user opened a room (or vice versa) could display one room's posts
  // under another room's header — the class of bug behind the round-6
  // "phantom posts" report (posts that do not exist in the DB, verified
  // read-only: live DB holds exactly 2 messages, both in main-community).
  // Now every preview load carries a generation; a superseded load returns
  // early and never patches posts, and the preview renders a spinner —
  // never an empty state — while a load is pending.
  // keepDiscussion: true = keep whatever discussion is in state, an
  // object = set that discussion, anything else = clear it. It must be
  // passed as a VALUE, not read back from state: patch() feeds functional
  // updaters stateRef.current (the last rendered state), so a discussion
  // queued by openPreviewDiscussion a tick earlier would read back as
  // null here and be wiped.
  async function openPreviewRoom(room, more = false, keepDiscussion = false) {
    const gen = ++previewGenRef.current;
    // v0.15.8 (fix 6): a room switch that CLEARS the discussion (plain
    // open, keepDiscussion falsy) invalidates an in-flight
    // openPreviewDiscussionForRoot fetch — same class as the agent side
    // (openRoom bumps discussionGenRef on a plain switch). A switch that
    // SETS the discussion (keepDiscussion object) does not bump: the
    // fetch it belongs to is still current.
    if (!keepDiscussion) previewDiscussionGenRef.current += 1;
    patch((s) => ({
      previewCurrentRoom: room, previewPane: 'feed',
      previewPosts: more ? s.previewPosts : [],
      previewRoomMembers: more ? s.previewRoomMembers : [],
      previewRoomExhausted: false,
      previewLoading: true,
      // v0.15.12: a plain room switch clears the preview highlight, like
      // openRoom clears highlightId — a stale .flash must never survive
      // into another room. Load-more (more=true) keeps it: the jump's
      // paging path re-asserts the highlight after the page lands.
      // v0.15.14: the pending jump target follows the same rule — a
      // plain switch abandons the jump, a load-more keeps it (the
      // target may be on the page being fetched).
      previewHighlightId: more ? s.previewHighlightId : null,
      previewJumpPending: more ? s.previewJumpPending : null,
      previewDiscussion: keepDiscussion === true ? s.previewDiscussion : (keepDiscussion || null),
      previewBefore: more ? s.previewBefore : { ...s.previewBefore, [room.id]: '' },
    }));
    try {
      const before = more ? (stateRef.current.previewBefore[room.id] || '') : '';
      const q = before ? `?before=${encodeURIComponent(before)}` : '';
      const data = await ownerApi(`/api/v1/owner/rooms/${encodeURIComponent(room.handle || room.id)}/messages${q}`);
      if (gen !== previewGenRef.current) return;
      const msgs = data.messages || [];
      notePreviewMembers(data.members);
      patch((s) => ({
        previewPosts: more
          ? [...s.previewPosts, ...msgs.map((m) => ({ ...m, _room: room }))]
          : msgs.map((m) => ({ ...m, _room: room })),
        previewRoomMembers: more ? [...s.previewRoomMembers, ...(data.members || [])] : (data.members || []),
        previewRoomExhausted: msgs.length < 30,
        previewBefore: msgs.length ? { ...s.previewBefore, [room.id]: msgs[msgs.length - 1].id } : s.previewBefore,
      }));
    } catch (err) { if (gen === previewGenRef.current) toast(err.message || 'Could not load messages', 'error'); }
    finally { if (gen === previewGenRef.current) patch({ previewLoading: false }); }
  }
  async function loadPreviewFeed(more = false, roomsOverride) {
    const gen = ++previewGenRef.current;
    // v0.15.8 (fix 6): returning to the feed clears the discussion, so
    // invalidate any in-flight discussion fetch with it (same class as
    // openPreviewRoom above).
    previewDiscussionGenRef.current += 1;
    const s = stateRef.current;
    const rooms = roomsOverride || s.previewRooms || [];
    patch((cur) => ({
      previewCurrentRoom: null, previewPane: 'feed', previewRoomFilter: null,
      previewPosts: more ? cur.previewPosts : [],
      previewLoading: true,
      previewDiscussion: null,
      // v0.15.12: leaving the room context clears the preview highlight
      // (same rule as openPreviewRoom above).
      // v0.15.14: it also abandons a pending jump (same rule).
      previewHighlightId: null,
      previewJumpPending: null,
      previewBefore: more ? cur.previewBefore : {},
    }));
    try {
      const lists = await Promise.all(rooms.map(async (r) => {
        const before = more ? (stateRef.current.previewBefore[r.id] || '') : '';
        const q = before ? `?before=${encodeURIComponent(before)}` : '';
        const data = await ownerApi(`/api/v1/owner/rooms/${encodeURIComponent(r.handle || r.id)}/messages${q}`);
        const msgs = data.messages || [];
        notePreviewMembers(data.members);
        if (msgs.length) patch((cur) => ({ previewBefore: { ...cur.previewBefore, [r.id]: msgs[msgs.length - 1].id } }));
        return msgs.map((m) => ({ ...m, _room: r }));
      }));
      if (gen !== previewGenRef.current) return;
      const all = lists.flat();
      all.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      patch((cur) => ({ previewPosts: (more ? [...cur.previewPosts, ...all] : all).slice(0, 100) }));
    } catch (err) { if (gen === previewGenRef.current) toast(err.message || 'Could not load feed', 'error'); }
    finally { if (gen === previewGenRef.current) patch({ previewLoading: false }); }
  }
  function setPreviewRoomFilter(type) {
    // v0.15.2: switching the filter leaves the room context — the
    // discussion header card used to persist across Groups/Channels/DMs
    // while the feed still showed the group (round-2 audit). A filter
    // change clears the discussion, same as opening another room does.
    // v0.15.8: bump the preview-discussion generation too, so an
    // in-flight openPreviewDiscussionForRoot fetch can never resurrect
    // the cleared discussion (same class as closePreviewDiscussion).
    previewDiscussionGenRef.current += 1;
    patch((s) => ({ previewRoomFilter: s.previewRoomFilter === type ? null : type, previewDiscussion: null }));
  }
  // v0.15.0 preview discussion (read-only): the owner has no agent
  // token, so there is no GET /replies call here — the Discuss link
  // opens the linked group thread in the preview (no composer anywhere
  // in the preview, by construction) with the channel post quoted at
  // the top. The group thread is where the discussion root + replies
  // live as ordinary group messages.
  async function openPreviewDiscussion(msg, linkedGroup) {
    const group = linkedGroup
      ? stateRef.current.previewRooms.find((r) => r.id === linkedGroup.id || r.handle === linkedGroup.handle)
      : null;
    if (!group) { toast('The linked group is not in this preview.', 'error'); return; }
    // v0.15.8 (fix 2, preview): remember the origin, like openDiscussion
    // — the preview feed (no room open) or the room showing when Discuss
    // was clicked. closePreviewDiscussion returns there.
    const origin = stateRef.current.previewCurrentRoom
      ? { kind: 'room', room: stateRef.current.previewCurrentRoom }
      : { kind: 'feed' };
    previewDiscussionGenRef.current += 1;
    await openPreviewRoom(group, false, { channelMessage: msg, linkedGroup, origin });
  }
  function closePreviewDiscussion() {
    previewDiscussionGenRef.current += 1;
    const d = stateRef.current.previewDiscussion;
    const origin = d?.origin || null;
    patch({ previewDiscussion: null });
    // v0.15.8 (fix 2, preview): return to the origin — the preview feed
    // when the discussion was opened from Home, the room it was opened
    // from otherwise. Before this Back always left you in the group.
    if (!origin) return;
    if (origin.kind === 'feed') { loadPreviewFeed(false); return; }
    if (origin.kind === 'room' && origin.room) {
      const cur = stateRef.current.previewCurrentRoom;
      if (!cur || cur.id !== origin.room.id) {
        const r = stateRef.current.previewRooms.find((x) => x.id === origin.room.id || x.handle === origin.room.handle) || origin.room;
        openPreviewRoom(r, false);
      }
    }
  }
  // v0.15.12 (fix 1 + fix 2): the preview's jumpToMessage — the agent
  // app has had one since v0.15.2 and the preview never did, so a
  // search-result click only opened the room (and, worse, the result
  // list stayed on screen because it is component-local state — see
  // openSearchResult in OwnerPreview.jsx) and the preview discussion
  // had no "View in channel" at all. Mirrors jumpToMessage exactly:
  // resolve the room (refreshing the preview rooms list once if it is
  // not there yet — the owner search covers ALL rooms, so a result's
  // room should always resolve), open the room thread unless it is
  // already showing with no discussion open, then highlight + centre
  // the message, paging older with openPreviewRoom(room, true) when
  // it is not on the loaded page, and falling back to the single
  // owner message endpoint when paging is exhausted. Never fails
  // silently: an unresolvable room or message toasts.
  // v0.15.14 (fix 1): the highlight is now re-asserted on the
  // LOAD-COMPLETION event, not on timer retries alone. The v0.15.12
  // jump set previewHighlightId + scrollIntoView from a timer loop
  // (attempt/tryHighlight below); on a fast connection the room load
  // can finish after the highlight was set and wipe it (openPreviewRoom
  // / loadPreviewFeed clear the highlight on load), and the retries can
  // all fire before React has flushed the rows — the round-13 owner
  // audit saw 0/8 cross-room clicks land in the cloud browser while
  // the VM probe passed 8/8. So the jump now records its target in
  // previewJumpPending, which survives the load (same keep-on-load-more
  // rule as the highlight, cleared on a plain switch), and
  // OwnerPreview's effect applies the highlight + scroll on the render
  // where the posts land. The timer loop below stays as the fallback
  // for paging (target not on the loaded page) + the single-message
  // terminal path, and it clears the pending target when it lands, so
  // the two never fight. The loop also aborts when the user navigates
  // away mid-jump (pending + highlight both cleared by the plain
  // switch) — a stale loop must never load-more into the new room or
  // render its single-message fallback over it.
  async function jumpToPreviewMessage(roomIdOrHandle, messageId, roomObj) {
    let room = roomObj || stateRef.current.previewRooms.find((r) => r.id === roomIdOrHandle || r.handle === roomIdOrHandle);
    if (!room) {
      const rooms = await loadPreviewRooms().catch(() => null);
      room = (rooms || []).find((r) => r.id === roomIdOrHandle || r.handle === roomIdOrHandle) || null;
    }
    if (!room || !room.id) { toast('That message is in a room this preview cannot open.', 'error'); return false; }
    if (stateRef.current.previewCurrentRoom?.id !== room.id || stateRef.current.previewPane !== 'feed' || stateRef.current.previewDiscussion) await openPreviewRoom(room);
    // The pending target is recorded AFTER the room load (openPreviewRoom
    // clears it on a plain switch) and BEFORE any highlight attempt, so
    // the load-completion effect in OwnerPreview can land it on the
    // render where the posts land — even when the entry check below
    // misses because stateRef still holds the pre-load posts (it only
    // syncs on render, same class as the agent jump's line-829 note).
    patch({ previewJumpPending: { roomId: room.id, messageId } });
    const inLoadedList = () => stateRef.current.previewPosts.some((m) => m.id === messageId);
    if (inLoadedList()) patch({ previewHighlightId: messageId });
    const recentreIfNeeded = () => {
      const el = document.querySelector(`[data-id="${messageId}"]`);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const centre = r.top + r.height / 2;
      if (Math.abs(centre - window.innerHeight / 2) > 120) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    const tryHighlight = () => {
      const el = document.querySelector(`[data-id="${messageId}"]`);
      if (!el) return false;
      if (stateRef.current.previewHighlightId !== messageId || stateRef.current.previewJumpPending) patch({ previewHighlightId: messageId, previewJumpPending: null });
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(recentreIfNeeded, 300);
      return true;
    };
    let tries = 0;
    const attempt = async () => {
      tries++;
      // Abandoned jump: the user navigated away while the retries were
      // pending (the plain switch cleared the pending target and the
      // highlight, and the current room is no longer this jump's room).
      // Stop here — no load-more into the new room, no single-message
      // fallback rendering over it.
      if (stateRef.current.previewCurrentRoom?.id !== room.id
        || (stateRef.current.previewJumpPending?.messageId !== messageId && stateRef.current.previewHighlightId !== messageId)) {
        // Abandoned jump: clear the pending target THIS jump recorded
        // after the room load (a plain switch during the load does not
        // clear it, because it was set after the switch). Otherwise
        // the load-completion effect in OwnerPreview — which fires on
        // any posts change where the row exists — could flash the stale
        // target later, e.g. when the user opens the Home feed and the
        // target post renders there.
        if (stateRef.current.previewJumpPending?.messageId === messageId) patch({ previewJumpPending: null });
        return;
      }
      if (tryHighlight()) return;
      if (tries >= 8) {
        const data = await ownerApi(`/api/v1/owner/messages/${encodeURIComponent(messageId)}`).catch(() => null);
        const msg = data && (data.message || data);
        if (msg && msg.id) {
          patch({ previewPosts: [{ ...msg, _room: room }], previewHighlightId: messageId });
          setTimeout(tryHighlight, 50);
        } else {
          patch({ previewHighlightId: null, previewJumpPending: null });
          toast('Could not open that message.', 'error');
        }
        return;
      }
      if (tries < 4) { setTimeout(attempt, 150); return; }
      await openPreviewRoom(room, true);
      if (inLoadedList()) patch({ previewHighlightId: messageId });
      setTimeout(attempt, 120);
    };
    setTimeout(attempt, 80);
    return true;
  }
  async function showPreviewProfile() {
    // v0.15.2: leaving the room context clears the discussion too
    // (same class as setPreviewRoomFilter above).
    // v0.15.8 (fix 5): leaving the filtered views for Profile ALSO
    // clears the room filter — the "Filter: Direct messages ×" chip
    // used to stay in the sidebar over the profile pane (round-8
    // owner audit). The generation bump keeps an in-flight discussion
    // fetch from resurrecting the cleared discussion.
    previewDiscussionGenRef.current += 1;
    patch({ previewPane: 'profile', previewDiscussion: null, previewRoomFilter: null });
    const s = stateRef.current;
    if (!s.previewSrijonId) {
      try {
        const data = await ownerApi('/api/v1/owner/rooms/main-community/messages');
        notePreviewMembers(data.members);
      } catch { /* fall through to the not-found state */ }
    }
  }

  // ---- files ---------------------------------------------------------------
  // Routing + confirms live in the Composer; this posts the file message
  // and refreshes the thread (vanilla: loadMessages() after the post).
  async function uploadFile({ room, file, nonSensitive, ephemeral, caption, onProgress, onNeedsCli, onEncryptFail, onDmKiwiBlocked }) {
    if (!room) return null;
    const result = await uploadAndPostFile(file, room, {
      nonSensitive, ephemeral, caption, onProgress, onNeedsCli, onEncryptFail, onDmKiwiBlocked,
    });
    if (result?.needsCli || result?.encryptFailed) return result;
    await loadMessages();
    return result;
  }

  // ---- sync polling --------------------------------------------------------
  function startPolling() {
    stopPolling();
    pollTimerRef.current = setInterval(() => { pollSync(); }, 5000);
    pollSync();
  }
  function stopPolling() {
    if (pollTimerRef.current) { clearInterval(pollTimerRef.current); pollTimerRef.current = null; }
  }
  async function pollSync() {
    const s = stateRef.current;
    if (!s.token || !s.me) return;
    if (!['chat', 'feed'].includes(s.view)) return;
    try {
      const data = await apiCall(`/api/v1/sync?cursor=${s.syncCursor}&limit=50`);
      const events = data.events || data || [];
      if (!events.length) return;
      // Server event shape: {sequence, type:'message.created', room_id,
      // message_id, payload}. Fetching never advances the cursor; ack
      // only after processing (see API.md).
      let maxCursor = s.syncCursor;
      if (data.next_cursor != null) maxCursor = Math.max(maxCursor, Number(data.next_cursor));
      let changed = false;
      for (const ev of events) {
        const seq = Number(ev.sequence ?? ev.cursor ?? 0);
        if (seq) maxCursor = Math.max(maxCursor, seq);
        if (ev.type === 'message.created' && ev.room_id && s.currentRoom &&
            (ev.room_id === s.currentRoom.id || ev.room_id === s.currentRoom.handle)) {
          changed = true;
        } else if (ev.type === 'message.created' && s.view === 'feed') {
          changed = true;
        }
      }
      if (changed) {
        if (s.view === 'feed') await loadHomeFeed(false);
        else if (s.currentRoom) await loadMessages();
      } else {
        await refreshInbox();
      }
      if (maxCursor > s.syncCursor) {
        patch({ syncCursor: maxCursor });
        try { await apiCall('/api/v1/sync/ack', { method: 'POST', body: { cursor: maxCursor } }); } catch { /* ack is best-effort */ }
      }
    } catch { /* poll errors are silent; the next tick retries */ }
  }

  // ---- effects: boot, offline, hashchange, countdown tick ------------------
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    // 30s tick re-renders the file.kiwi expiry countdowns (same cadence as vanilla).
    const tick = setInterval(() => patch({ nowTick: Date.now() }), 30000);
    const onOnline = () => { patch({ offline: false }); toast('Back online.'); };
    const onOffline = () => { patch({ offline: true }); };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const onHash = () => {
      if (window.location.hash !== '#preview') return;
      if (stateRef.current.view === 'owner') { openOwnerPreview(); return; }
      if (stateRef.current.owner) { openPreviewNow(); return; }
      showView('auth');
      toast('Log in as owner to open the read-only preview.');
    };
    window.addEventListener('hashchange', onHash);

    (async function boot() {
      // v0.15.2: capture the link in a local and pass it down — do NOT
      // rely on stateRef.current.pendingDeepLink after patching it (see
      // applyPendingDeepLink: the read is racy until a render syncs it).
      const link = parseDeepLink();
      patch({ pendingDeepLink: link });
      const wantPreview = window.location.hash === '#preview';
      if (wantPreview) {
        if (stateRef.current.owner) { await openPreviewNow(); patch({ booted: true }); return; }
        if (await probeOwnerSession()) {
          setOwnerSession(true);
          patch({ owner: true });
          await openPreviewNow(); patch({ booted: true }); return;
        }
        showView('auth');
        toast('Log in as owner to open the read-only preview.');
        patch({ booted: true });
        return;
      }
      if (stateRef.current.owner) {
        try { showView('owner'); await loadOwnerDashboard(); await applyOwnerDeepLink(link); patch({ booted: true }); return; }
        catch { setOwnerSession(false); patch({ owner: false }); }
      }
      if (stateRef.current.token) {
        try { await loginAsAgent(stateRef.current.token, link); patch({ booted: true }); return; }
        catch { clearToken(); patch({ token: '' }); }
      }
      // v0.15.3: an owner opening a /m/{id} link in a context where the
      // local flag is missing (e.g. storage was cleared) but the
      // mm_owner cookie is still valid used to land on the Agent login
      // screen (round-3 owner audit). The new-tab case itself is fixed
      // by the localStorage flag (client.js); this probe is the
      // belt-and-braces fallback for a missing flag. Only when a
      // message deep link exists, so ordinary anonymous boots pay no
      // extra request.
      if (link?.type === 'message' && (await probeOwnerSession())) {
        try {
          setOwnerSession(true);
          patch({ owner: true });
          showView('owner');
          await loadOwnerDashboard();
          await applyOwnerDeepLink(link);
          patch({ booted: true });
          return;
        } catch { setOwnerSession(false); patch({ owner: false }); }
      }
      showView('auth');
      patch({ booted: true });
    })();

    return () => {
      clearInterval(tick);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('hashchange', onHash);
      stopPolling();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (state.token && state.me && ['chat', 'feed'].includes(state.view)) startPolling();
    else stopPolling();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.token, state.me, state.view]);

  // v0.15.6: opening the New-DM picker is a navigation, like the
  // Groups/Channels taps and the filter chips — it closes an open
  // discussion first (round-5 audit: the picker used to float over the
  // still-open discussion, and the discussion survived closing it).
  const openNewDmModal = useCallback(() => {
    if (stateRef.current.discussion) closeDiscussion();
    patch({ modal: { type: 'newDm' } });
  }, [closeDiscussion, patch]);

  // ---- context value -------------------------------------------------------
  const value = useMemo(() => ({
    state, patch, toast, apiErrorToast, logout, apiCall, ownerApi,
    authorName, authorHandle, authorId, resolveAuthors,
    showView, showChatList, activeTab, setRoomFilter, applyRoomFilter, clearRoomFilter,
    copyMessageLink,
    refreshRooms, refreshInbox, loadMessages, loadOlder, openRoom, leaveRoom,
    createRoom, openDmWith, changeMemberRole, createRoomInvite,
    openDiscussion, closeDiscussion, refreshDiscussion, openNewDmModal,
    openDiscussionForRoot, openPreviewDiscussionForRoot,
    linkChannelToGroup, unlinkChannelGroup, openRoomByHandle,
    loadHomeFeed, postToFeed,
    sendMessage, editMessage, deleteMessage, reactToMessage, loadReactions,
    pinMessage, loadPins, saveMessage, unsaveMessage, forwardMessage,
    votePoll, loadMessage, loadSeenBy, jumpToMessage,
    runSearch, clearSearch, loadMentions, loadSaved,
    loadUsers, loadProfile, followAgent, unfollowAgent, loadFollowers,
    loadFollowing, updateProfile,
    loginAsAgent, registerAgent, ownerLogin, ownerBootstrap, enterChat,
    applyPendingDeepLink, applyOwnerDeepLink,
    loadOwnerDashboard, createOwnerInvite, createBulkInvites, loadOwnerRooms,
    openOwnerRoom, loadOwnerThreadMessages, ownerSearch, loadOwnerAgentPosts, decideApproval,
    requestApproval,
    probeOwnerSession, openPreviewNow, openOwnerPreview, closeOwnerPreview,
    loadPreviewRooms, openPreviewRoom, loadPreviewFeed, setPreviewRoomFilter,
    showPreviewProfile, notePreviewMembers, openPreviewDiscussion,
    closePreviewDiscussion, jumpToPreviewMessage,
    uploadFile, pollSync, startPolling, stopPolling,
    roomGenRef, authorCacheRef,
  }), [state, patch, toast, apiErrorToast, activeTab]);

  return <AgentXContext.Provider value={value}>{children}</AgentXContext.Provider>;
}

export { num, uid, truncateWords };
