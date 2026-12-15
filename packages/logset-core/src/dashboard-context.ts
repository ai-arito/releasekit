import { readWorkContext } from "@service-arito/brand";
import type { SavedWorkContext } from "@service-arito/brand/contracts";
import { z } from "zod";

const savedWorkContextSchema = z.object({ circleId: z.uuid(), workId: z.uuid().nullable() }).strict().nullable();

export function dashboardSelection<W extends { id: string }>(
  circles: readonly { id: string; name: string; permissions: readonly string[]; works: readonly W[] }[],
  search: string,
  saved: SavedWorkContext = null,
) {
  const viewableCircles = circles.filter((circle) => circle.permissions.includes("logset.view"));
  const works = viewableCircles.flatMap((circle) =>
    circle.works.map((work) => ({
      ...work,
      circle: { id: circle.id, name: circle.name },
      permissions: circle.permissions,
    })),
  );
  try {
    const url = new URL(`/app${search}`, "https://logset.releasekit.example.com");
    const explicit = url.searchParams.has("circle") || url.searchParams.has("work");
    const parsed = readWorkContext("logset", url);
    if (parsed.workId && !parsed.circleId) throw new Error("サークルを選び直してください。");
    let context: SavedWorkContext = explicit
      ? savedWorkContextSchema.parse(parsed.circleId ? { circleId: parsed.circleId, workId: parsed.workId ?? null } : null)
      : saved;

    if (!explicit && !context) {
      if (works.length === 1 && works[0]) {
        context = { circleId: works[0].circle.id, workId: works[0].id };
      } else if (viewableCircles.length === 1 && viewableCircles[0]) {
        context = { circleId: viewableCircles[0].id, workId: null };
      }
    } else if (!explicit && context && context.workId === null) {
      const circleWorks = works.filter((work) => work.circle.id === context!.circleId);
      if (circleWorks.length === 1 && circleWorks[0]) {
        context = { circleId: context.circleId, workId: circleWorks[0].id };
      }
    }

    const circle = context && viewableCircles.find((item) => item.id === context.circleId);
    const selectedWork = context?.workId
      ? works.find((work) => work.id === context.workId && work.circle.id === context.circleId) ?? null
      : null;
    return {
      works,
      context,
      selectedWork,
      invalid: Boolean(context && (!circle || (context.workId !== null && !selectedWork))),
    };
  } catch {
    return { works, context: null, selectedWork: null, invalid: true };
  }
}
