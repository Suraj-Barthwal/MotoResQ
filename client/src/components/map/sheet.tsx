'use client'
import { useEffect, useRef, useState } from 'react'
import { t } from '@/lib/i18n'

const snaps = [0.3, 0.6, 0.94]

/** A bottom sheet on phones that can be dragged or toggled, and a plain side panel on wide screens. */
export function Sheet({ children, onCover, step, wide }: { children: React.ReactNode; wide?: boolean; onCover: (pixels: number) => void; step?: string }) {
  const [part, setPart] = useState(0.6)
  const [dragging, setDragging] = useState(false)
  const inside = useRef<HTMLDivElement>(null)
  useEffect(() => { inside.current?.scrollTo({ top: 0 }) }, [step]) // a new step starts at its headline
  const box = useRef<HTMLDivElement>(null)
  const start = useRef<{ y: number; part: number; moved: boolean }>(undefined)
  const room = () => box.current?.parentElement?.clientHeight || 1
  useEffect(() => {
    if (dragging) return
    const tell = () => onCover(matchMedia('(min-width: 64rem)').matches ? 0 : Math.round(part * room()))
    tell()
    addEventListener('resize', tell)
    return () => removeEventListener('resize', tell)
  }, [part, dragging, onCover])
  const end = () => {
    if (!start.current) return
    if (start.current.moved) setPart((p) => snaps.reduce((a, b) => Math.abs(b - p) < Math.abs(a - p) ? b : a))
    setDragging(false)
  }
  return (
    <div ref={box} style={{ '--part': `${part * 100}%` } as React.CSSProperties}
      className={`absolute inset-x-0 bottom-0 z-10 flex h-(--part) flex-col rounded-t-2xl bg-ground shadow-[0_-4px_24px_rgb(0_0_0/.16)] lg:static lg:h-full ${wide ? 'lg:w-[56%]' : 'lg:w-[30rem]'} lg:shrink-0 lg:rounded-none lg:shadow-none ${dragging ? '' : 'transition-[height] duration-200'}`}>
      <button type="button" aria-label={part > 0.6 ? t.map.showMap : t.map.showMore} className="flex h-11 w-full shrink-0 cursor-grab touch-none items-center justify-center lg:hidden"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = { y: e.clientY, part, moved: false }; setDragging(true) }}
        onPointerMove={(e) => {
          const s = start.current
          if (!s || !dragging) return
          if (Math.abs(e.clientY - s.y) > 6) s.moved = true
          if (s.moved) setPart(Math.min(0.94, Math.max(0.2, s.part + (s.y - e.clientY) / room())))
        }}
        onPointerUp={end} onPointerCancel={end}
        onClick={() => { if (!start.current?.moved) setPart(part > 0.6 ? 0.3 : part > 0.3 ? 0.94 : 0.6); start.current = undefined }}>
        <span className="h-1.5 w-14 rounded-full bg-line" />
      </button>
      {/* relative, so visually hidden inputs scroll with the content instead of stretching the page */}
      <div ref={inside} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-8 lg:px-6 lg:pt-6">{children}</div>
    </div>
  )
}
