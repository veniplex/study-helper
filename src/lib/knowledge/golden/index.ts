import { computerScienceCourse } from "./computer-science"
import { economicsCourse } from "./economics"
import { lawCourse } from "./law"
import type { GoldenCourse } from "./types"

export { computerScienceCourse, economicsCourse, lawCourse }
export * from "./types"

/** The golden mini-courses of the knowledge package (concept 9.1), from three different fields. */
export const GOLDEN_COURSES: GoldenCourse[] = [economicsCourse, lawCourse, computerScienceCourse]
