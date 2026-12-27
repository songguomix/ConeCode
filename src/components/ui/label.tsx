"use client"
import * as React from "react"
import { cn } from "cn"
function Label({ className, ...props }: React.ComponentProps<"label">) {
  return <label data-slot="label" className={cn("flex items-center gap-2 text-[14px] font-medium leading-none text-foreground select-none peer-disabled:opacity-50", className)} {...props} />
}
export { Label }
