"use client"
import * as React from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { cn } from "cn"

function Popover({ ...props }: PopoverPrimitive.Root.Props) { return <PopoverPrimitive.Root data-slot="popover" {...props} /> }
function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) { return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} /> }
function PopoverContent({ className, align = "start", alignOffset = 0, side = "top", sideOffset = 8, ...props }: PopoverPrimitive.Popup.Props & Pick<PopoverPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner align={align} alignOffset={alignOffset} side={side} sideOffset={sideOffset} className="isolate z-50">
        <PopoverPrimitive.Popup data-slot="popover-content" className={cn("z-50 flex w-72 flex-col gap-1 rounded-2xl border border-border bg-popover p-2 text-[14px] text-popover-foreground shadow-xl outline-none transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0", className)} {...props} />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  )
}
function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) { return <div data-slot="popover-header" className={cn("flex flex-col gap-1 p-2", className)} {...props} /> }
function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) { return <PopoverPrimitive.Title data-slot="popover-title" className={cn("text-[15px] font-semibold", className)} {...props} /> }
function PopoverDescription({ className, ...props }: PopoverPrimitive.Description.Props) { return <PopoverPrimitive.Description data-slot="popover-description" className={cn("text-[13px] text-muted-foreground", className)} {...props} /> }
export { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger }
