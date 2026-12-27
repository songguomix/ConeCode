import * as React from "react"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

function BubbleGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="bubble-group" className={cn("flex min-w-0 flex-col gap-2", className)} {...props} />
}
const bubbleVariants = cva("group/bubble relative flex w-fit max-w-full min-w-0 flex-col gap-1.5", {
  variants: {
    variant: {
      default: "[&_[data-slot=bubble-content]]:bg-primary [&_[data-slot=bubble-content]]:text-primary-foreground",
      secondary: "[&_[data-slot=bubble-content]]:border [&_[data-slot=bubble-content]]:border-border [&_[data-slot=bubble-content]]:bg-card [&_[data-slot=bubble-content]]:text-foreground",
      muted: "[&_[data-slot=bubble-content]]:bg-muted [&_[data-slot=bubble-content]]:text-foreground",
      tinted: "[&_[data-slot=bubble-content]]:bg-[var(--accent-bg)] [&_[data-slot=bubble-content]]:text-foreground",
      outline: "[&_[data-slot=bubble-content]]:border-border [&_[data-slot=bubble-content]]:bg-background [&_[data-slot=bubble-content]]:text-foreground",
      ghost: "[&_[data-slot=bubble-content]]:p-0 [&_[data-slot=bubble-content]]:text-foreground",
      destructive: "[&_[data-slot=bubble-content]]:bg-[var(--error-bg)] [&_[data-slot=bubble-content]]:text-[var(--error)]",
    },
  },
  defaultVariants: { variant: "default" },
})
function Bubble({ variant = "default", align = "start", className, ...props }: React.ComponentProps<"div"> & VariantProps<typeof bubbleVariants> & { align?: "start" | "end" }) {
  return <div data-slot="bubble" data-variant={variant} data-align={align} className={cn(bubbleVariants({ variant }), align === "end" && "items-end", className)} {...props} />
}
function BubbleContent({ className, render, ...props }: useRender.ComponentProps<"div">) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">({
      className: cn("w-fit max-w-full min-w-0 rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed break-words", className),
    }, props),
    render,
    state: { slot: "bubble-content" },
  })
}
function BubbleReactions({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="bubble-reactions" className={cn("inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-[13px]", className)} {...props} />
}
export { BubbleGroup, Bubble, BubbleContent, BubbleReactions }
