/**
 * SLOT: what already exists for this topic ("12 cards", "5 questions") as action chips.
 *
 * The item read API (`src/lib/items/queries.ts`) did not exist when the topic screens were
 * built, so this renders nothing. When it lands, count the topic's cards and questions
 * here and link each chip to its practice route. Kept in its own file so the topic detail
 * page does not change when that happens.
 */
export async function TopicItemsSlot(_props: {
  userId: string
  topicId: string
  basePath: string
}) {
  void _props
  return null
}
