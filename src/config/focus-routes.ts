/**
 * Focused flows: the app chrome (TabBar, rail, TopBar, timer chip) steps out of the
 * way and the page renders as one centred column. One list, so adding a session
 * route later means adding one line here. Patterns match the locale-less pathname.
 */
const FOCUSED_ROUTES: readonly RegExp[] = [
  // Review session over due cards
  /^\/study(\/|$)/,
  // Studying a single deck
  /^\/studies\/[^/]+\/[^/]+\/decks\/[^/]+\/study(\/|$)/,
  // Running a quiz: only the run, the quiz detail page keeps the course chrome
  /^\/studies\/[^/]+\/[^/]+\/quizzes\/[^/]+\/run(\/|$)/,
  // Learning sessions and mock exams (routes arrive with their packages)
  /^\/session(\/|$)/,
  /^\/mock-exam(\/|$)/,
]

export function isFocusedRoute(pathname: string): boolean {
  return FOCUSED_ROUTES.some((pattern) => pattern.test(pathname))
}
