/**
 * Адреса файлу для клієнта. Same-origin шлях: SvelteKit-проксі /api тримає
 * завантаження й превʼю на origin застосунку (ADR-0006).
 */
export function fileUrl(id: string): string {
  return `/api/files/${id}`;
}
