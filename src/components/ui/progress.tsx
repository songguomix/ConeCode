import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import { cn } from "cn"

function Progress({ className, children, value, ...props }: ProgressPrimitive.Root.Props) {
  return (
    <ProgressPrimitive.Root value={value} data-slot="progress" className={cn("flex w-full flex-nowrap items-center gap-2.5", className)} {...props}>
      {children}
      <ProgressTrack><ProgressIndicator /></ProgressTrack>
    </ProgressPrimitive.Root>
  )
}
function ProgressTrack({ className, ...props }: ProgressPrimitive.Track.Props) {
  return <ProgressPrimitive.Track className={cn("relative h-2 flex-1 overflow-hidden rounded-full bg-muted", className)} data-slot="progress-track" {...props} />
}
function ProgressIndicator({ className, ...props }: ProgressPrimitive.Indicator.Props) {
  return <ProgressPrimitive.Indicator data-slot="progress-indicator" className={cn("h-full rounded-full bg-primary transition-all", className)} {...props} />
}
function ProgressLabel({ className, ...props }: ProgressPrimitive.Label.Props) {
  return <ProgressPrimitive.Label className={cn("shrink-0 text-[14px] font-medium", className)} data-slot="progress-label" {...props} />
}
function ProgressValue({ className, ...props }: ProgressPrimitive.Value.Props) {
  return <ProgressPrimitive.Value className={cn("order-3 shrink-0 text-[12px] font-medium tabular-nums text-muted-foreground", className)} data-slot="progress-value" {...props} />
}
export { Progress, ProgressTrack, ProgressIndicator, ProgressLabel, ProgressValue }
