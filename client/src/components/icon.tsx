const paths: Record<string, string> = {
  fuel: 'M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h14M8 7h4v4H8zM15 10h2a2 2 0 0 1 2 2v4a1.500 1.500 0 0 0 3 0V8l-3-3',
  mechanic: 'M14.500 6.500a4 4 0 0 1 5-3.800L17 5.200l.6 2.200 2.200.6 2.500-2.500a4 4 0 0 1-5.300 4.700L8 19.200a2.200 2.200 0 0 1-3.200-3.200l9-9z',
  puncture: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 3v5M12 16v5M3 12h5M16 12h5',
  battery: 'M3 8h18v11H3zM6 8V5h3v3M15 8V5h3v3M6.500 13.500h4M15.500 11.500v4M13.500 13.500h4',
  tow: 'M2 17V9h7l3 4h0V6l9 5M2 17h2M8 17h8M12 13h7l2 2v2h-1M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  ev: 'M13 2 5 13h6l-1 9 9-12h-6z',
  lockout: 'M8 15a5 5 0 1 1 4.600-3L21 12v4h-3v-2h-2v2h-3.400A5 5 0 0 1 8 15zM8 10h0',
}
export function Icon({ name }: { name: string }) {
  return (
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.800" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name] ?? paths.mechanic} />
    </svg>
  )
}
