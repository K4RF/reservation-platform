const actionPaths = {
  search: 'm16 16 4 4m-2.5-8.5a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z',
  chevron: 'm9 6 6 6-6 6',
  check: 'm5 12 4 4L19 6',
  photos: 'M4 6h14v12H4zM18 9h2v11H7M4 16l4-4 3 3 2-2 5 5',
} as const

export function ActionIcon({ name }: { name: keyof typeof actionPaths }) {
  return (
    <svg
      className="action-icon"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={actionPaths[name]} />
    </svg>
  )
}
