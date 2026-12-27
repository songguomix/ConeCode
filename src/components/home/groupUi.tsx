import { memberColor, memberInitials, type CloudWorkspace } from './enterpriseStore';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';

export function MemberAvatar({ name, size = 32, className = '' }: { name: string; size?: number; className?: string }) {
  return (
    <Avatar
      className={className}
      style={{ width: size, height: size }}
      aria-label={name}
      title={name}
    >
      <AvatarFallback
        className="text-white"
        style={{ backgroundColor: memberColor(name, []), color: '#fff', fontSize: Math.max(11, Math.round(size * 0.36)) }}
      >
        {memberInitials(name)}
      </AvatarFallback>
    </Avatar>
  );
}

export function GroupAvatar({ group, size = 44 }: { group: Pick<CloudWorkspace, 'name' | 'members'>; size?: number }) {
  const members = (group.members || []).filter((member) => member.name).slice(0, 4);
  if (members.length <= 1) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
        style={{ width: size, height: size, fontSize: Math.round(size * 0.34) }}
        aria-hidden="true"
      >
        {group.name.trim().slice(0, 1) || '群'}
      </span>
    );
  }
  return (
    <span
      className="grid shrink-0 grid-cols-2 gap-[2px] overflow-hidden rounded-xl bg-[var(--bg-4)] p-[3px]"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {members.map((member) => (
        <i
          key={member.id}
          className="not-italic flex items-center justify-center rounded-[3px] font-semibold text-white"
          style={{ backgroundColor: memberColor(member.name, []), fontSize: Math.max(10, Math.round(size * 0.24)) }}
        >
          {memberInitials(member.name)}
        </i>
      ))}
    </span>
  );
}

export function formatMessageClock(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return sameDay ? hm : `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
}

export function formatRelativeShort(timestamp: number): string {
  const diff = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes}分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}天前`;
  return `${Math.floor(days / 30)}个月前`;
}
