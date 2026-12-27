"use client"
import * as React from "react"
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"

interface MessageScrollerContextValue {
  viewport: HTMLDivElement | null
  setViewport: (el: HTMLDivElement | null) => void
  atStart: boolean
  atEnd: boolean
  scrollToEnd: (behavior?: ScrollBehavior) => void
  scrollToStart: (behavior?: ScrollBehavior) => void
  autoScroll: boolean
  defaultScrollPosition: "end" | "start"
}

const MessageScrollerContext = React.createContext<MessageScrollerContextValue | null>(null)

function useScrollerContext() {
  const ctx = React.useContext(MessageScrollerContext)
  if (!ctx) throw new Error("MessageScroller components must be used inside MessageScrollerProvider")
  return ctx
}

function MessageScrollerProvider({ children, autoScroll = true, defaultScrollPosition = "end" }: { children: React.ReactNode; autoScroll?: boolean; defaultScrollPosition?: "end" | "start" }) {
  const [viewport, setViewport] = React.useState<HTMLDivElement | null>(null)
  const [atStart, setAtStart] = React.useState(true)
  const [atEnd, setAtEnd] = React.useState(true)
  const initializedForRef = React.useRef<HTMLDivElement | null>(null)

  const scrollToEnd = React.useCallback((behavior: ScrollBehavior = "smooth") => {
    if (!viewport) return
    viewport.scrollTo({ top: viewport.scrollHeight, behavior })
  }, [viewport])

  const scrollToStart = React.useCallback((behavior: ScrollBehavior = "smooth") => {
    if (!viewport) return
    viewport.scrollTo({ top: 0, behavior })
  }, [viewport])

  React.useEffect(() => {
    if (!viewport) return
    const updateBounds = () => {
      setAtStart(viewport.scrollTop <= 8)
      setAtEnd(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 40)
    }
    viewport.addEventListener("scroll", updateBounds, { passive: true })
    const observer = new ResizeObserver(() => {
      const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
      if (autoScroll && distanceFromBottom < 120) viewport.scrollTop = viewport.scrollHeight
      updateBounds()
    })
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
    if (initializedForRef.current !== viewport) {
      initializedForRef.current = viewport
      viewport.scrollTop = defaultScrollPosition === "end" ? viewport.scrollHeight : 0
    }
    updateBounds()
    return () => {
      viewport.removeEventListener("scroll", updateBounds)
      observer.disconnect()
    }
  }, [viewport, autoScroll, defaultScrollPosition])

  const value = React.useMemo<MessageScrollerContextValue>(() => ({
    viewport, setViewport, atStart, atEnd, scrollToEnd, scrollToStart, autoScroll, defaultScrollPosition,
  }), [viewport, atStart, atEnd, scrollToEnd, scrollToStart, autoScroll, defaultScrollPosition])

  return <MessageScrollerContext.Provider value={value}>{children}</MessageScrollerContext.Provider>
}

function MessageScroller({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-scroller" className={cn("group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden", className)} {...props} />
}

function MessageScrollerViewport({ className, ...props }: React.ComponentProps<"div">) {
  const { setViewport } = useScrollerContext()
  return <div ref={setViewport} data-slot="message-scroller-viewport" className={cn("size-full min-h-0 min-w-0 overflow-y-auto overscroll-contain", className)} {...props} />
}

function MessageScrollerContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-scroller-content" className={cn("flex h-max min-h-full flex-col gap-4 px-6 py-6", className)} {...props} />
}

function MessageScrollerItem({ className, scrollAnchor, ...props }: React.ComponentProps<"div"> & { scrollAnchor?: boolean }) {
  return <div data-slot="message-scroller-item" data-scroll-anchor={scrollAnchor || undefined} className={cn("min-w-0 shrink-0", className)} {...props} />
}

function MessageScrollerButton({ direction = "end", className, children, render, variant = "secondary", size = "icon-sm", ...props }: React.ComponentProps<typeof Button> & { direction?: "start" | "end" }) {
  const { atStart, atEnd, scrollToEnd, scrollToStart } = useScrollerContext()
  const active = direction === "end" ? !atEnd : !atStart
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      render={render}
      data-active={active ? "" : undefined}
      className={cn("absolute left-1/2 z-10 -translate-x-1/2 rounded-full border border-border bg-background text-foreground shadow-md transition-all data-[active=false]:pointer-events-none data-[active=false]:opacity-0", direction === "end" ? "bottom-4" : "top-4", className)}
      onClick={(event) => { props.onClick?.(event); direction === "end" ? scrollToEnd() : scrollToStart() }}
      {...props}
    >
      {children ?? (direction === "end" ? <ArrowDownIcon /> : <ArrowUpIcon />)}
    </Button>
  )
}

export { MessageScrollerProvider, MessageScroller, MessageScrollerViewport, MessageScrollerContent, MessageScrollerItem, MessageScrollerButton }
export function useMessageScroller() {
  const { scrollToEnd, scrollToStart, viewport } = useScrollerContext()
  return { scrollToEnd, scrollToStart, viewport }
}
export function useMessageScrollerScrollable() {
  const { atStart, atEnd } = useScrollerContext()
  return { start: !atStart, end: !atEnd }
}
export function useMessageScrollerVisibility() {
  return { currentAnchorId: null, visibleMessageIds: [] as string[] }
}
