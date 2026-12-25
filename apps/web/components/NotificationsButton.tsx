/**
 * NOT-01: the Notifications button with the number unread, which the live connection keeps current. It opens
 * the notifications panel (README section 7); the full list is a link inside it.
 */
export function NotificationsButton({
  unread,
  compact,
  onOpen,
}: {
  unread: number;
  compact?: boolean;
  onOpen: () => void;
}) {
  const count = unread ? (
    <span className="count" aria-hidden="true">
      {unread}
    </span>
  ) : null;
  const label = unread ? `Notifications, ${unread} unread` : 'Notifications';
  if (compact) {
    return (
      <button
        type="button"
        className="iconbtn bell-compact"
        aria-label={label}
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9M10 20h4" />
        </svg>
        {count}
      </button>
    );
  }
  return (
    <button
      type="button"
      className="btn alt bell"
      aria-label={label}
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      Notifications
      {count}
    </button>
  );
}
