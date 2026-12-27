import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Button } from "@/components/ui/button"

const attachmentVariants = cva("inline-flex max-w-full items-center gap-2.5 rounded-xl border border-border bg-card text-card-foreground", {
  variants: {
    size: { default: "px-3 py-2 text-[13px]", sm: "px-2.5 py-1.5 text-[13px]" },
    orientation: { horizontal: "flex-row", vertical: "flex-col" },
  },
  defaultVariants: { size: "default", orientation: "horizontal" },
})
function Attachment({ className, size = "default", orientation = "horizontal", state = "done", ...props }: React.ComponentProps<"div"> & VariantProps<typeof attachmentVariants> & { state?: string }) {
  return <div data-slot="attachment" data-state={state} className={cn(attachmentVariants({ size, orientation }), className)} {...props} />
}
function AttachmentMedia({ className, ...props }: React.ComponentProps<"div"> & { variant?: string }) {
  return <div data-slot="attachment-media" className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground [&_svg]:size-4", className)} {...props} />
}
function AttachmentContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="attachment-content" className={cn("min-w-0 flex-1", className)} {...props} />
}
function AttachmentTitle({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="attachment-title" className={cn("block truncate font-medium", className)} {...props} />
}
function AttachmentDescription({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="attachment-description" className={cn("block truncate text-muted-foreground", className)} {...props} />
}
function AttachmentActions({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="attachment-actions" className={cn("flex shrink-0 items-center", className)} {...props} />
}
function AttachmentAction({ className, variant = "ghost", ...props }: React.ComponentProps<typeof Button>) {
  return <Button type="button" variant={variant} size="icon-xs" className={cn(className)} {...props} />
}
export { Attachment, AttachmentMedia, AttachmentContent, AttachmentTitle, AttachmentDescription, AttachmentActions, AttachmentAction }
