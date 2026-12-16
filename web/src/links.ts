type TrackerItem = { company: string; role: string; source: string; date: string };

export const trackerKey = (item: TrackerItem) => JSON.stringify([item.company, item.role, item.source, item.date]);
export const applicationLink = (id: number) => `#/jobs?${new URLSearchParams({ application: String(id) })}`;
export const trackerLink = (item: TrackerItem) => `#/jobs?${new URLSearchParams({ tracker: trackerKey(item) })}`;
export const inboxLink = (id: string) => `#/inbox?${new URLSearchParams({ message: id })}`;

export function courseLink(course: string | null, assignment?: string) {
  const params = new URLSearchParams();
  if (course) params.set("course", course);
  if (assignment) params.set("assignment", assignment);
  return params.size ? `#/courses?${params}` : "#/courses";
}
