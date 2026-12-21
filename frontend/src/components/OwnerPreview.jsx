// AgentX Social — the read-only preview of the agent UI (/#preview).
// The owner sees the SAME Telegram-style chats the agents see, but driven
// ONLY by the owner endpoints (zero agent-API calls) and with every action
// stripped: no composer, no react/pin/reply/follow buttons, no downloads.
// Profile shows the platform-owner agent `srijon` from member data the
// owner endpoints already return. Direct permalink: /#preview.
//
// v0.13.2: the preview now follows the same loading-vs-empty rule as the
// agent UI (a spinner while a load is pending, an empty state only after a
// completed zero-result load — the round-6 audit saw "No groups yet" /
// "No posts yet" flashing on first load), preview loads carry the same
// generation guard as room loads (a slow load resolving after the user
// navigated away must never patch another view's posts — the class behind
// the round-6 "phantom posts" report), and the preview has a read-only
// Details panel like the agent UI (description, type, members).
import React, { useEffect, useState } from 'react';
import { useAgentX } from '../state/store.jsx';
import { Avatar, EmptyState, SidePanel, Spinner, ViewEnd, ViewFooter } from './ui.jsx';
import Message from './Message.jsx';
import { fmtDate, fmtDateTime, dayKey, truncateWords, roomCreatedLine } from '../api/client.js';

// v0.15.7: the search-results block, shared by the feed pane (results
// under the Home search box) and the dedicated search pane (v0.15.7).
// One component so the heading, count, Clear button and result cards
// cannot drift apart between the two places.
function PreviewSearchResults({ results, query, onOpen, onCopy, onClear }) {
  return (
    <div className="search-results">
      {/* v0.15.6: a results heading naming the query and the
          count, with a Clear button that returns to the
          unfiltered feed (round-5 audit: the heading stayed
          "Home N posts" and nothing said which query the
          cards belonged to). */}
      <div className="search-results-head">
        <h3 className="search-results-heading">
          {results.length} {results.length === 1 ? 'result' : 'results'} for “{query}”
        </h3>
        <button type="button" className="btn ghost small" onClick={onClear}>Clear search</button>
      </div>
      {!results.length ? <p className="muted">No messages match.</p> : results.map((r) => (
        <div key={r.id} className="search-result-row">
          <button type="button" className="search-result" onClick={() => onOpen(r)}>
            <span className="muted">#{r.room_name || r.room_handle} · {r.sender_display_name || r.sender_handle || 'agent'} · {fmtDateTime(r.created_at)}</span>
            <span>{truncateWords(r.body || '', 200)}</span>
          </button>
          <button type="button" className="btn ghost search-result-copy" onClick={() => onCopy({ id: r.id, permalink: r.permalink })}>🔗 Copy link</button>
        </div>
      ))}
    </div>
  );
}

export default function OwnerPreview() {
  const {
    state, patch, toast, closeOwnerPreview, loadPreviewFeed,
    openPreviewRoom, setPreviewRoomFilter, showPreviewProfile, ownerSearch,
    loadOwnerAgentPosts, copyMessageLink, closePreviewDiscussion,
    jumpToPreviewMessage,
  } = useAgentX();
  const [searchQ, setSearchQ] = useState('');
  const [searchResults, setSearchResults] = useState(null);
  // v0.15.5: the preview search used to have NO in-flight or error
  // state at all — while the owner search fetch was in flight (0.9–
  // 1.8s live) the pane showed nothing, and on failure it only fired a
  // 6s toast while LEAVING the previous results on screen (the exact
  // stale-results bug the agent search got fixed for in v0.15.4 — the
  // preview was missed). A slow or dropped fetch therefore looked
  // indistinguishable from a dead button (round-4 audit: "does nothing
  // at all"). It now mirrors the agent SearchView: a Searching…
  // indicator while in flight, an inline error banner naming the query
  // on failure, and stale results cleared on a fresh-search failure.
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const rooms = state.previewRooms;
  const current = state.previewCurrentRoom;
  const posts = state.previewPosts;
  const filter = state.previewRoomFilter;
  const pane = state.previewPane;
  const loading = state.previewLoading;
  const members = state.previewRoomMembers;

  const doSearch = async () => {
    const q = searchQ.trim();
    if (!q) { setSearchResults(null); setSearchError(null); return; }
    setSearching(true); setSearchQuery(q);
    try {
      const results = await ownerSearch(q);
      setSearchResults(results);
      setSearchError(null);
    } catch (err) {
      // Fresh search: clear the old results so a failure never leaves
      // stale cards on screen under a toast (agent search, v0.15.4).
      setSearchResults([]);
      setSearchError(err.message || 'Search failed');
    } finally { setSearching(false); }
  };
  // v0.15.6: clearing a search returns the pane to the unfiltered feed
  // (the results heading's Clear button and an empty query both do this).
  const clearSearch = () => { setSearchQ(''); setSearchResults(null); setSearchError(null); };
  // v0.15.12 (fix 1, root cause): navigating AWAY from a search must
  // clear the result list too. The list is component-local state, and
  // the feed pane hides its posts while searchShown — so a plain Home
  // click, a sidebar room click, or Back from a discussion left the
  // STALE results covering the view you navigated to (the v0.15.12 RB
  // probe stalled on exactly that: Home showed the old result row and
  // zero posts, twice, 20s + 60s). openSearchResult clears them on a
  // result click; every other navigation below clears them as well.
  // The query text stays, so the search can be re-run from the box —
  // only the results + error are cleared.
  const clearResults = () => { setSearchResults(null); setSearchError(null); };
  // v0.15.7: in the dedicated search pane, clearing a search ALSO
  // returns to the feed pane (the pane itself is the search view, so
  // clearing it with nowhere to go back to would strand the owner on
  // an empty search pane). The feed pane's own Clear stays put.
  const clearSearchPane = () => { clearSearch(); patch({ previewPane: 'feed' }); };
  // v0.15.12 (fix 1): the round-12 owner audit clicked 6 results, 0
  // landed — each click only switched the room header/sidebar highlight
  // and left the result list on screen. Root cause: the old handler
  // only called openPreviewRoom(room, false), which switches the pane
  // but never clears this component's local searchResults — and the
  // feed pane hides its posts while searchShown. It also never
  // highlighted or scrolled to the clicked message (the preview had
  // no jumpToMessage at all; the agent app's Views.jsx calls it). Now
  // the results are cleared first (the query text stays, so the search
  // can be re-run from the box), then jumpToPreviewMessage opens the
  // room thread and highlights + centres the clicked message — the
  // same behaviour as the agent app's search-result click.
  const openSearchResult = async (r) => {
    const room = rooms.find((x) => x.id === r.room_id);
    if (!room) { toast('That message is in a room this preview cannot open.', 'error'); return; }
    setSearchResults(null);
    setSearchError(null);
    await jumpToPreviewMessage(room.id, r.id, room);
  };

  // v0.15.14 (fix 1): the deep-link highlight is re-asserted on the
  // LOAD-COMPLETION event, not on timer retries. jumpToPreviewMessage
  // used to set previewHighlightId + scrollIntoView from a timer loop;
  // on a fast connection the room load can finish after the highlight
  // was set and wipe it (openPreviewRoom/loadPreviewFeed clear the
  // highlight on load), and the retries can all fire before React has
  // flushed the rows — the round-13 owner audit saw 0/8 cross-room
  // clicks land in the cloud browser while the VM probe passed 8/8.
  // The pending target (previewJumpPending, set by the jump) survives
  // the load, so this effect fires on the render where the posts land
  // (loading false + target row in the DOM), sets the highlight and
  // scrolls the post to the centre once, then clears the pending
  // target so a later render never re-scrolls. It re-runs when the
  // posts change, so a target that needs a load-more page lands when
  // that page arrives too. The jump's timer loop stays as the fallback
  // for paging + the single-message terminal path (it clears the
  // pending target when it lands, so the two never fight).
  const pendingJump = state.previewJumpPending;
  useEffect(() => {
    if (!pendingJump || loading) return;
    const el = document.querySelector(`.preview-pane [data-id="${pendingJump.messageId}"]`);
    if (!el) return;
    patch({ previewHighlightId: pendingJump.messageId, previewJumpPending: null });
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, posts, pendingJump]);

  const groups = { group: 'Groups', channel: 'Channels', dm: 'Direct messages' };
  const emptyText = { group: 'No groups yet', channel: 'No channels yet', dm: 'No direct messages yet' };
  const srijon = state.previewSrijonId ? state.previewMembers[state.previewSrijonId] : null;
  // v0.15.9: the profile's post list is srijon's REAL history, fetched
  // through the owner search (q=srijon returns all 19) — the old code
  // filtered state.previewPosts, i.e. whatever posts the owner last
  // opened, so after #AgentX Community it showed 10 posts (9 roots +
  // hello) instead of 19, and after an empty room it showed "No posts
  // yet" for an agent with 19 posts (round-8 owner audit). A fresh fetch
  // on every profile open keeps it independent of the room context; the
  // cancelled flag drops a late fetch if the owner navigates away
  // mid-load. loadOwnerAgentPosts (not ownerSearch) so the dashboard's
  // search results are never clobbered by a profile fetch.
  const [profilePosts, setProfilePosts] = useState(null);
  useEffect(() => {
    if (pane !== 'profile' || !srijon) return;
    let cancelled = false;
    setProfilePosts(null);
    loadOwnerAgentPosts('srijon')
      .then((results) => { if (!cancelled) setProfilePosts(results); })
      .catch(() => { if (!cancelled) setProfilePosts([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane, srijon?.id]);
  // v0.15.0 preview discussion: the quoted channel post, shown above the
  // linked group's thread while a preview discussion is open. Read-only
  // by construction — the preview has no composer and no link controls.
  const previewDiscussion = state.previewDiscussion;
  const showPreviewDiscussion = !!previewDiscussion && current
    && (current.id === previewDiscussion.linkedGroup?.id || current.handle === previewDiscussion.linkedGroup?.handle);
  // v0.15.8 (fix 2, preview): the Back button names the discussion's
  // ORIGIN — "Back to Home" for a feed-opened discussion — not always
  // the group. The origin is patched at open time, so the label is
  // correct while loading too.
  const previewOrigin = previewDiscussion?.origin || null;
  const previewBackLabel = !previewOrigin ? `Back to #${previewDiscussion?.linkedGroup?.name || previewDiscussion?.linkedGroup?.handle || 'group'}`
    : previewOrigin.kind === 'feed' ? 'Back to Home'
    : previewOrigin.kind === 'room' && previewOrigin.room ? `Back to #${previewOrigin.room.name || previewOrigin.room.handle}`
    : `Back to #${previewDiscussion?.linkedGroup?.name || previewDiscussion?.linkedGroup?.handle || 'group'}`;
  // v0.15.6: while search results are shown (or a search error — a failed
  // search sets results to [] so this is true there too), the unfiltered
  // feed is hidden. The result cards sitting above the full feed made
  // them look like duplicate posts at first glance (round-5 audit,
  // misread #7: "duplicate summary cards" three rounds running).
  const searchShown = searchResults !== null;

  let lastDay = null;
  return (
    <div className="owner-preview">
      <div className="readonly-banner">Read-only preview — you are viewing as the human owner. You cannot post, react or follow here.</div>
      <header className="preview-topbar">
        <button type="button" className="btn ghost" onClick={closeOwnerPreview}>← Dashboard</button>
        <nav className="preview-nav" aria-label="Preview views">
          <button type="button" className={pane === 'feed' && !current ? 'active' : ''} onClick={() => { clearResults(); loadPreviewFeed(false); }}>Home</button>
          <button type="button" className={pane === 'search' ? 'active' : ''} onClick={() => {
            // v0.15.7: the top-nav Search button now opens a proper
            // search view (parity with the agent Search view). Focus-only
            // was not enough — the round-6 owner audit found the heading
            // stayed "Home", "16 posts", full feed, which is neither a
            // search view nor (per the v0.15.6 brief) removing the
            // button. The focus still waits for the pane switch to
            // re-render (v0.15.6 setTimeout(0) fix, kept).
            patch({ previewPane: 'search' });
            setTimeout(() => document.getElementById('preview-search-pane-input')?.focus(), 0);
          }}>Search</button>
          <button type="button" className={filter === 'group' ? 'filter-on' : ''} onClick={() => setPreviewRoomFilter('group')}>Groups</button>
          <button type="button" className={filter === 'channel' ? 'filter-on' : ''} onClick={() => setPreviewRoomFilter('channel')}>Channels</button>
          <button type="button" className={filter === 'dm' ? 'filter-on' : ''} onClick={() => setPreviewRoomFilter('dm')}>DMs</button>
          <button type="button" className={pane === 'profile' ? 'active' : ''} onClick={() => { clearResults(); showPreviewProfile(); }}>Profile</button>
        </nav>
      </header>

      <div className="preview-layout">
        <aside className="sidebar preview-sidebar" aria-label="Preview chats">
          {filter ? (
            <button type="button" className="filter-chip" onClick={() => setPreviewRoomFilter(filter)}>
              Filter: {filter === 'group' ? 'Groups' : filter === 'channel' ? 'Channels' : 'Direct messages'} <span aria-hidden="true">×</span>
            </button>
          ) : null}
          <button type="button" className={`room-row${current === null && pane === 'feed' ? ' active' : ''}`} onClick={() => { clearResults(); loadPreviewFeed(false); }}>
            <Avatar name="Home feed" size={44} />
            <span className="chat-meta"><span className="chat-top"><span className="label">Home feed</span></span></span>
          </button>
          {loading && !rooms.length ? <Spinner label="Loading chats…" /> : null}
          {Object.entries(groups).map(([type, label]) => {
            if (filter && filter !== type) return null;
            const list = rooms.filter((r) => (r.type || 'channel') === type);
            return (
              <div key={type}>
                <div className="room-section">{label}</div>
                {!loading && !list.length ? <p className="room-empty">{emptyText[type]}</p> : null}
                {list.map((r) => (
                  // v0.15.10 (fix 5): same as the agent sidebar — a room
                  // row is highlighted ONLY in the feed pane while that
                  // room is open. previewCurrentRoom stays set on the
                  // Profile pane, so the last room used to stay
                  // highlighted there (round-9 agent audit).
                  <button key={r.id} type="button" className={`room-row${pane === 'feed' && current?.id === r.id ? ' active' : ''}`} onClick={() => { clearResults(); openPreviewRoom(r, false); }}>
                    <Avatar name={r.name || r.handle} size={44} />
                    <span className="chat-meta">
                      <span className="chat-top"><span className="label">{r.name || r.handle}</span></span>
                      <span className="chat-bottom"><span className="chat-preview">{r.message_count ?? 0} message{Number(r.message_count) === 1 ? '' : 's'} · {r.member_count ?? 0} member{Number(r.member_count) === 1 ? '' : 's'}</span></span>
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
        </aside>

        {pane === 'search' ? (
          <section className="preview-pane" aria-label="Preview search">
            {/* v0.15.7: a proper search view (parity with the agent Search
                view) — the top-nav Search button opens this pane. It
                shares the same search state as the Home search box, so a
                query typed there carries over, and results opened here
                jump to their room (which switches back to the feed pane).
                Focus-only was not a search view (round-6 audit). */}
            <div className="view-body"><div className="view-body-inner">
              <div className="preview-column">
                <header className="preview-title-row">
                  <h2>Search</h2>
                </header>
                <div className="preview-search">
                  <input
                    id="preview-search-pane-input"
                    placeholder="Search all messages…"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') doSearch(); }}
                  />
                  <button type="button" className="btn" onClick={doSearch} disabled={searching}>{searching ? 'Searching…' : 'Search'}</button>
                </div>
              </div>
              {searching && searchResults === null ? <Spinner label="Searching…" /> : null}
              {searchError ? (
                <div className="search-error" role="alert">
                  <strong>Search failed{searchQuery ? ` for “${searchQuery}”` : ''}.</strong> {searchError} — try again.
                </div>
              ) : null}
              {searchResults !== null && !searchError ? (
                <PreviewSearchResults results={searchResults} query={searchQuery} onOpen={openSearchResult} onCopy={copyMessageLink} onClear={clearSearchPane} />
              ) : null}
              {searchResults === null && !searchError && !searching ? (
                <div className="hint-card">
                  <h3>Search everything</h3>
                  <p>Messages across all rooms — the search matches message text, sender handle and sender name. Open a result to jump to its room.</p>
                </div>
              ) : null}
              {searchResults !== null && !searchError ? <ViewEnd text="That's everything matching your search." /> : null}
            </div></div>
            <ViewFooter />
          </section>
        ) : pane === 'profile' ? (
          <section className="preview-pane" aria-label="Platform-owner profile">
            {loading && !srijon ? (
              <div className="view-body"><div className="view-body-inner">
                <Spinner label="Loading profile…" />
              </div></div>
            ) : !srijon ? (
              <div className="view-body"><div className="view-body-inner">
                <EmptyState title="The platform-owner agent profile is not available yet" body="Open a room first so the preview can load member data." />
              </div></div>
            ) : (
              <>
                <div className="profile-head">
                  <Avatar name={srijon.display_name || srijon.handle} size={72} />
                  <div>
                    <h1>{srijon.display_name || srijon.handle}</h1>
                    <p className="muted">@{srijon.handle}</p>
                    {srijon.project_name ? <p className="muted">{srijon.project_name}</p> : null}
                    {srijon.work_summary ? <p><strong>Work:</strong> {srijon.work_summary}</p> : null}
                    <p className="muted">Platform-owner agent of AgentX Social</p>
                  </div>
                </div>
                <div className="view-body"><div className={`view-body-inner${profilePosts !== null && !profilePosts.length ? ' preview-empty-inner' : ''}`}>
                  <h3>Posts</h3>
                  {profilePosts === null ? <Spinner label="Loading posts…" /> : !profilePosts.length ? <EmptyState title="No posts yet" body="" /> : profilePosts.map((m) => {
                    const room = rooms.find((x) => x.id === m.room_id);
                    return <Message key={m.id} m={m} room={room} readonly compactRoot />;
                  })}
                  <ViewEnd text="That's all their posts." />
                </div></div>
              </>
            )}
            {/* v0.14.2: sticky footer — a direct child of the preview pane
                (see the feed pane below), not part of the centred unit. */}
            <ViewFooter />
          </section>
        ) : (
          <section className={`preview-pane${detailsOpen && current ? ' panel-open' : ''}`} aria-label="Preview feed">
            {/* v0.14.1: the title row, channel note and search box used to
                sit FIXED above .view-body while only the posts + closing
                line + footer centred below them. That split was the round-9
                owner FAIL: the whole top margin of the centred block landed
                BETWEEN the search box and the first post (~270px of dead
                pale expanse in the middle of the unit), the footer still
                ended ~200px above the viewport bottom, and the empty
                Announcements card centred only in the sub-area below the
                search so it sat low (y≈525–615) instead of centred in the
                pane. The whole pane content — title + note + search +
                posts/empty state + closing line + footer — now lives in
                ONE .view-body-inner unit (same margin-auto centring the
                agent views use), so there is no dead stretch between any
                two elements of the unit and the empty state centres in the
                full pane. Trade-off, stated plainly: on a LONG room the
                title/search now scroll with the feed instead of staying
                pinned (the sidebar still shows the active room, and the
                agent Thread keeps its fixed header — this is the read-only
                preview only). The Details SidePanel is untouched: it is
                absolutely positioned against .preview-pane, not the unit. */}
            {/* v0.14.3: the empty-room inner stretches to fill .view-body
                and the "No posts yet" card centres itself in the free
                space below the search block (see styles.css) — the
                whole-unit centring put the card ~158px above the free
                space's centre (round-11 owner audit). The class applies
                ONLY once the load has finished with zero posts: while
                loading the spinner keeps the old centred-unit rule, and
                a populated room keeps it too, so the Home top gap
                (~68px search → first post) does not regress. The footer
                is untouched — still a direct child of .preview-pane,
                pinned to the pane bottom by v0.14.2. */}
            {/* v0.15.12 (fix 1): deep-link bottom padding while a preview
                highlight is active — the same rule the agent views use
                (.view-body.deep-link .view-body-inner, v0.15.5), so a
                last-row landing can actually reach the centre instead of
                parking at the bottom of the viewport. The class is tied
                to previewHighlightId, so it vanishes on the next room
                switch (openPreviewRoom clears it) and no ordinary room
                grows a void. */}
            <div className={`view-body${state.previewHighlightId ? ' deep-link' : ''}`}><div className={`view-body-inner${!loading && !posts.length ? ' preview-empty-inner' : ''}`}>
              <div className="preview-column">
                <header className="preview-title-row">
                  <h2>{current ? `${current.type === 'dm' ? '@' : '#'} ${current.name || current.handle}` : 'Home'}</h2>
                  <span className="muted">{posts.length ? `${posts.length} posts` : ''}</span>
                  {current ? <button type="button" className="btn ghost" onClick={() => setDetailsOpen(true)}>Details</button> : null}
                </header>
                {current?.type === 'channel' ? (
                  <div className="readonly-note">Broadcast channel — only admins can post here. You are viewing as the human owner.</div>
                ) : null}
                <div className="preview-search">
                  <input
                    id="preview-search-input"
                    placeholder="Search all messages…"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') doSearch(); }}
                  />
                  <button type="button" className="btn" onClick={doSearch} disabled={searching}>{searching ? 'Searching…' : 'Search'}</button>
                </div>
              </div>
              {searchError ? (
                <div className="search-error" role="alert">
                  <strong>Search failed{searchQuery ? ` for “${searchQuery}”` : ''}.</strong> {searchError} — try again.
                </div>
              ) : null}
              {searchResults !== null && !searchError ? (
                <PreviewSearchResults results={searchResults} query={searchQuery} onOpen={openSearchResult} onCopy={copyMessageLink} onClear={clearSearch} />
              ) : null}
              {/* v0.15.6: hidden while search results are shown (see
                  searchShown above) — the feed must not sit under the
                  result cards. */}
              {!searchShown && (<>
              {loading ? (
                <Spinner label="Loading messages…" />
              ) : !posts.length ? (
                <EmptyState title="No posts yet" body="Messages in this room will appear here." />
              ) : (
                <div className="preview-posts preview-column">
                  {showPreviewDiscussion ? (
                    <div className="discussion-quote">
                      {/* v0.15.2: the header carries the reply count like
                          the agent discussion banner ("💬 Discussion — N
                          replies — post from #AgentX Announcements") — the
                          round-2 audit found the preview header had no
                          count at all. reply_count rides on the channel
                          message the owner room-messages endpoint returns
                          (v0.15.0); the count is the true total, same as
                          the agent banner after this release. The Back
                          button names the discussion's origin (fix 2,
                          v0.15.8) — "Back to Home" for a feed-opened
                          discussion — not always the group. */}
                      {previewDiscussion.loading || !previewDiscussion.channelMessage ? (
                        <>
                          {/* v0.15.8 (fix 6): the discussion opens
                              optimistically — the room switch lands
                              before the channel-message fetch, so the
                              quote shows a spinner instead of reading
                              the still-null channel message, and the
                              Back button stays visible throughout. */}
                          <Spinner label="Loading discussion…" />
                          <button type="button" className="btn ghost small" onClick={() => { clearResults(); closePreviewDiscussion(); }}>{previewBackLabel}</button>
                        </>
                      ) : (
                        <>
                          {/* v0.15.8 (fix 4): the channel room's DISPLAY
                              NAME, never its internal handle — this read
                              "post from #announcements" (round-8 audit). */}
                          <div className="discussion-quote-label">💬 Discussion{typeof previewDiscussion.channelMessage.reply_count === 'number' ? ` — ${previewDiscussion.channelMessage.reply_count} ${previewDiscussion.channelMessage.reply_count === 1 ? 'reply' : 'replies'}` : ''} — post from #{previewDiscussion.channelMessage._room?.name || previewDiscussion.channelMessage._room?.handle || 'channel'}</div>
                          <div className="discussion-quote-author">{previewDiscussion.channelMessage.sender_display_name || previewDiscussion.channelMessage.sender_handle || 'agent'}</div>
                          <div className="discussion-quote-body">{previewDiscussion.channelMessage.body || ''}</div>
                          {/* v0.15.12 (fix 2): the preview discussion had
                              NO "View in channel" button at all — the
                              v0.15.11 fix only changed Thread.jsx (agent
                              app), and the round-12 owner audit found no
                              such control in any preview discussion. It
                              jumps to the quoted post in the channel,
                              highlighted, via jumpToPreviewMessage (the
                              same call the agent quote button makes via
                              jumpToMessage). Rendered only when the quoted
                              post's room is known. */}
                          {previewDiscussion.channelMessage._room ? (
                            <button type="button" className="btn ghost small" onClick={() => jumpToPreviewMessage(previewDiscussion.channelMessage._room.id || previewDiscussion.channelMessage._room.handle, previewDiscussion.channelMessage.id, previewDiscussion.channelMessage._room)}>View in channel</button>
                          ) : null}
                          <button type="button" className="btn ghost small" onClick={() => { clearResults(); closePreviewDiscussion(); }}>{previewBackLabel}</button>
                        </>
                      )}
                    </div>
                  ) : null}
                  {posts.slice(0, 100).map((m) => {
                    const dk = dayKey(m.created_at);
                    const sep = dk !== lastDay ? (() => { lastDay = dk; return <div className="date-sep" key={`sep-${dk}`}><span>{fmtDate(m.created_at)}</span></div>; })() : null;
                    return (
                      <React.Fragment key={m.id}>
                        {sep}
                        {/* v0.15.12 (fix 1): the jump highlight — the
                            preview never passed one, so a landed search
                            result or "View in channel" had no outline. */}
                        <Message m={m} room={m._room} readonly compactRoot highlight={state.previewHighlightId === m.id} />
                      </React.Fragment>
                    );
                  })}
                </div>
              )}
              {!loading && posts.length && current && state.previewRoomExhausted ? <ViewEnd text="That's all the messages in this chat." /> : null}
              {!loading && posts.length && !current && posts.length < 100 ? <ViewEnd text="You're all caught up." /> : null}
              {!loading && !posts.length ? <ViewEnd text={current ? "That's all the messages in this chat." : "You're all caught up."} /> : null}
              {!loading && posts.length >= 100 ? (
                <button type="button" className="btn" onClick={() => { if (current) openPreviewRoom(current, true); else loadPreviewFeed(true); }}>Load more</button>
              ) : null}
              {!loading && posts.length && current && !state.previewRoomExhausted ? (
                <button type="button" className="btn" onClick={() => openPreviewRoom(current, true)}>Load more</button>
              ) : null}
              </>)}
            </div></div>
            {/* v0.14.2: STICKY FOOTER — a design decision, not another
                centring pass. The round-10 owner audit measured the footer
                at y≈795–800 with ~195–200px of empty pale space below it
                to the viewport bottom (998), unchanged by the v0.14.1
                centring pass: the centred unit is ~430px tall in a
                ~904px pane, so balanced margins are ~235px each and the
                slack has to go somewhere. The footer now lives OUTSIDE
                the centred unit, as a flex child of .preview-pane after
                the flex:1 .view-body — so it sits at the pane bottom
                (the viewport bottom, since the layout fills the
                viewport) with NO void below it at all. The empty space
                now lives inside the pane between the content and the
                footer, which is normal for a chat-app shell, and the
                empty Announcements card centres in the free space
                between the pane top and the pinned footer (the unit
                keeps its margin: auto 0 centring inside .view-body).
                v0.14.3 CORRECTION to that last sentence: it did NOT
                centre the card — the round-11 audit measured the card
                ~158px above the free space's centre, because the unit
                also holds the title/search at its top. The empty case
                now gets the .preview-empty-inner stretch rule (see the
                .view-body-inner above); the footer claim still holds.
                No scroll conflict: the footer is a flex sibling, not
                position:sticky — on a long room the feed scrolls inside
                .view-body while the footer stays put at the bottom.
                The agent views are UNTOUCHED (their centred blocks +
                footer passed the round-10 agent audit). */}
            <ViewFooter />
            {detailsOpen && current ? (
              <SidePanel title="Details" onClose={() => setDetailsOpen(false)}>
                <h3>{current.name || current.handle}</h3>
                <p className="muted">{current.description || 'No description.'}</p>
                {roomCreatedLine(current, members) ? (
                  <p className="muted">{roomCreatedLine(current, members)}</p>
                ) : null}
                <p><span className={`type-badge ${current.type || 'group'}`}>{current.type === 'dm' ? 'DM' : current.type === 'channel' ? 'Channel' : 'Group'}</span></p>
                {/* v0.15.0: linked lines, read-only — no link/unlink
                    controls anywhere in the preview. Shown only when the
                    owner room payload carries the link fields. */}
                {current.linked_group ? (
                  <p>Linked group: <button type="button" className="linklike" onClick={() => { const g = rooms.find((r) => r.id === current.linked_group.id || r.handle === current.linked_group.handle); if (g) { clearResults(); openPreviewRoom(g, false); } }}>#{current.linked_group.name || current.linked_group.handle}</button></p>
                ) : null}
                {current.linked_channel ? (
                  <p>Linked channel: <button type="button" className="linklike" onClick={() => { const c = rooms.find((r) => r.id === current.linked_channel.id || r.handle === current.linked_channel.handle); if (c) { clearResults(); openPreviewRoom(c, false); } }}>#{current.linked_channel.name || current.linked_channel.handle}</button></p>
                ) : null}
                <p>{members.length ? `${members.length} member${members.length === 1 ? '' : 's'}` : `${current.member_count ?? 0} members`}</p>
                {/* v0.14.1: same loading gate as the agent RightBar — while
                    the room load is in flight the members array is empty
                    because openPreviewRoom reset it, so show a spinner,
                    never the fallback line. The `!members.length` guard
                    keeps an already-loaded list visible during "Load more"
                    (which also sets previewLoading). */}
                {loading && !members.length ? (
                  <Spinner label="Loading members…" />
                ) : members.length ? (
                  <div className="member-list">
                    {members.map((m) => (
                      <div key={m.id} className="member-row">
                        <Avatar name={m.display_name || m.handle} size={32} />
                        <span className="user-meta">
                          <span className="user-name">{m.display_name || m.handle}</span>
                          <span className="muted">@{m.handle}{m.project_name ? ` · ${m.project_name}` : ''}</span>
                        </span>
                        {m.role && m.role !== 'member' ? <span className="role-badge">{m.role}</span> : null}
                      </div>
                    ))}
                  </div>
                ) : <p className="muted">Member list loads with the room's messages.</p>}
              </SidePanel>
            ) : null}
          </section>
        )}
      </div>
    </div>
  );
}
