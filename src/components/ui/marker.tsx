import * as React from "react"
import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

const markerVariants = cva("group/marker relative flex w-full items-center gap-2 text-[13px] text-muted-foreground", {
  variants: {
    variant: {
      default: "",
      separator: "my-1 before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border",
      border: "border-b border-border pb-2",
    },
  },
  defaultVariants: { variant: "default" },
})
function Marker({ className, variant = "default", render, ...props }: useRender.ComponentProps<"div"> & VariantProps<typeof markerVariants>) {
  return useRender({ defaultTagName: "div", props: mergeProps<"div">({ className: cn(markerVariants({ variant, className })) }, props), render, state: { slot: "marker", variant } })
}
function MarkerIcon({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="marker-icon" aria-hidden="true" className={cn("flex size-4 shrink-0 items-center justify-center", className)} {...props} />
}
function MarkerContent({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="marker-content" className={cn("min-w-0 break-words", className)} {...props} />
}
export { Marker, MarkerIcon, MarkerContent, markerVariants }
