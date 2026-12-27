import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

function Empty({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty" className={cn("flex w-full min-w-0 flex-col items-center justify-center gap-3 rounded-2xl p-8 text-center", className)} {...props} />
}
function EmptyHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-header" className={cn("flex max-w-sm flex-col items-center gap-2", className)} {...props} />
}
const emptyMediaVariants = cva("mb-2 flex size-12 shrink-0 items-center justify-center rounded-2xl bg-muted text-muted-foreground [&_svg]:size-5", {
  variants: { variant: { default: "bg-transparent", icon: "bg-muted" } },
  defaultVariants: { variant: "icon" },
})
function EmptyMedia({ className, variant = "icon", ...props }: React.ComponentProps<"div"> & VariantProps<typeof emptyMediaVariants>) {
  return <div data-slot="empty-icon" data-variant={variant} className={cn(emptyMediaVariants({ variant }), className)} {...props} />
}
function EmptyTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-title" className={cn("text-[16px] font-semibold text-foreground", className)} {...props} />
}
function EmptyDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <div data-slot="empty-description" className={cn("text-[14px] leading-relaxed text-muted-foreground", className)} {...props} />
}
function EmptyContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-content" className={cn("flex items-center justify-center gap-2 pt-1", className)} {...props} />
}
export { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent, EmptyMedia }
