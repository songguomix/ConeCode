import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

function InputGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="input-group"
      role="group"
      className={cn("relative flex h-10 w-full min-w-0 items-center rounded-[10px] border border-input bg-background transition-shadow focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring has-[>textarea]:h-auto has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col", className)}
      {...props}
    />
  )
}
const inputGroupAddonVariants = cva("flex items-center justify-center text-muted-foreground select-none", {
  variants: { align: { "inline-start": "order-first pl-3", "inline-end": "order-last pr-2.5", "block-start": "order-first w-full justify-start px-3 pt-2", "block-end": "order-last w-full justify-between px-3 pb-2.5" } },
  defaultVariants: { align: "inline-start" },
})
function InputGroupAddon({ className, align = "inline-start", ...props }: React.ComponentProps<"div"> & VariantProps<typeof inputGroupAddonVariants>) {
  return <div role="group" data-slot="input-group-addon" data-align={align} className={cn(inputGroupAddonVariants({ align }), className)} {...props} />
}
function InputGroupButton({ className, type = "button", variant = "ghost", size, ...props }: Omit<React.ComponentProps<typeof Button>, "size" | "type"> & { size?: "icon-xs" | "icon-sm" | "xs" | "sm"; type?: "button" | "submit" | "reset" }) {
  const mapped = size === "icon-xs" ? "icon-xs" : size === "icon-sm" ? "icon-sm" : size === "xs" ? "xs" : size === "sm" ? "sm" : "icon-xs"
  return <Button type={type} variant={variant} size={mapped} className={cn(mapped === "icon-xs" && "size-8", className)} {...props} />
}
function InputGroupText({ className, ...props }: React.ComponentProps<"span">) {
  return <span className={cn("flex items-center gap-2 text-[13px] text-muted-foreground [&_svg]:size-4", className)} {...props} />
}
function InputGroupInput({ className, ...props }: React.ComponentProps<"input">) {
  return <Input data-slot="input-group-control" className={cn("h-full flex-1 rounded-none border-0 bg-transparent focus-visible:ring-0", className)} {...props} />
}
function InputGroupTextarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return <Textarea data-slot="input-group-control" className={cn("min-h-20 flex-1 resize-none rounded-none border-0 bg-transparent py-3 shadow-none focus-visible:ring-0", className)} {...props} />
}
export { InputGroup, InputGroupAddon, InputGroupButton, InputGroupText, InputGroupInput, InputGroupTextarea }
