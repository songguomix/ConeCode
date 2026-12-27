import * as React from "react"
import { cn } from "cn"

function MessageGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-group" className={cn("flex min-w-0 flex-col gap-4", className)} {...props} />
}
function Message({ className, align = "start", ...props }: React.ComponentProps<"div"> & { align?: "start" | "end" }) {
  return <div data-slot="message" data-align={align} className={cn("group/message relative flex w-full min-w-0 items-start gap-3 text-[15px]", align === "end" && "flex-row-reverse", className)} {...props} />
}
function MessageAvatar({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-avatar" className={cn("flex shrink-0 items-center justify-center self-start", className)} {...props} />
}
function MessageContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-content" className={cn("flex min-w-0 max-w-[min(76%,680px)] flex-col gap-1.5 break-words", className)} {...props} />
}
function MessageHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-header" className={cn("flex items-center gap-2 px-1 text-[13px] font-medium text-muted-foreground", className)} {...props} />
}
function MessageFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-footer" className={cn("flex items-center gap-2 px-1 text-[13px] text-muted-foreground", className)} {...props} />
}
export { MessageGroup, Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader }
