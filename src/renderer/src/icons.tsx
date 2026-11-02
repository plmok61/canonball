function Icon({
  size = 16,
  children
}: {
  size?: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  )
}

export function ChevronRight({ size }: { size?: number }): React.JSX.Element {
  return (
    <Icon size={size}>
      <path d="M6 3.5 10.5 8 6 12.5" />
    </Icon>
  )
}

export function ChevronDown({ size }: { size?: number }): React.JSX.Element {
  return (
    <Icon size={size}>
      <path d="M3.5 6 8 10.5 12.5 6" />
    </Icon>
  )
}

export function Gear({ size }: { size?: number }): React.JSX.Element {
  return (
    <Icon size={size}>
      <circle cx="8" cy="8" r="2.25" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" />
    </Icon>
  )
}

export function ArrowUp({ size }: { size?: number }): React.JSX.Element {
  return (
    <Icon size={size}>
      <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
    </Icon>
  )
}

export function ArrowDown({ size }: { size?: number }): React.JSX.Element {
  return (
    <Icon size={size}>
      <path d="M8 3v10M3.5 8.5 8 13l4.5-4.5" />
    </Icon>
  )
}

export function Plus({ size }: { size?: number }): React.JSX.Element {
  return (
    <Icon size={size}>
      <path d="M8 3v10M3 8h10" />
    </Icon>
  )
}

export function Close({ size }: { size?: number }): React.JSX.Element {
  return (
    <Icon size={size}>
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
    </Icon>
  )
}

export function Clock({ size }: { size?: number }): React.JSX.Element {
  return (
    <Icon size={size}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.5 1.5" />
    </Icon>
  )
}

export function TrashCan({ size }: { size?: number }): React.JSX.Element {
  return (
    <Icon size={size}>
      <path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.6 8.5h6.8l.6-8.5M6.8 7v3.5M9.2 7v3.5" />
    </Icon>
  )
}
