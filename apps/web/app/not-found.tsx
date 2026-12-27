/** Without a style of its own: that of Next is written into the page, and our policy allows none of these. */
export default function NotFound() {
  return (
    <main className="empty">
      <h1>This is not here.</h1>
      <p>The address is wrong, or the page is gone.</p>
      <a className="button second" href="/cards">
        All cards
      </a>
    </main>
  );
}
