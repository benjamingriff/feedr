// Account scripts. They use whichever database DATABASE_URL names: the local one from .env, or the
// production one through the pnpm prod:* commands.
//   pnpm account:list            every account, with its id, home and how much it holds
//   pnpm account:nuke <userId>   deletes everything in an account except the account and its profile,
//                                and takes it out of a shared home (asks first)
import { createInterface } from 'node:readline/promises';
import { db } from '../src/db.ts';
import { accountDataCounts, clearAccountData, getHome, type AccountDataCounts } from '../src/service.ts';

const [command, userId] = process.argv.slice(2);
const host = new URL(process.env.DATABASE_URL!).host;

const describe = (c: AccountDataCounts) =>
  `${c.recipes} recipes, ${c.ingredients} ingredients, ${c.people - 1} archived people and ${c.services} planned cooks in its home`;

/** "a home of its own", or who it shares its home with. */
async function homeOf(user: { id: string; household_id: string }) {
  const others = (await getHome({ id: user.id, householdId: user.household_id })).members.filter(
    (m) => m.id !== user.id,
  );
  return others.length ? `home shared with ${others.map((m) => m.name).join(', ')}` : 'a home of its own';
}

try {
  if (command === 'list') {
    const users = await db
      .selectFrom('users')
      .select(['id', 'name', 'clerk_user_id', 'household_id'])
      .orderBy('created_at')
      .execute();
    console.log(`Accounts on ${host}:`);
    for (const user of users) {
      const login = user.clerk_user_id ? `Clerk ${user.clerk_user_id}` : 'tokens only';
      console.log(
        `  ${user.id}  ${user.name} (${login}, ${await homeOf(user)}): ${describe(await accountDataCounts(user.id))}`,
      );
    }
  } else if (command === 'nuke' && userId) {
    const user = await db
      .selectFrom('users')
      .select(['id', 'name', 'household_id'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) throw new Error(`No account ${userId} on ${host}. pnpm account:list shows them.`);
    const home = await homeOf(user);
    console.log(`This deletes ${describe(await accountDataCounts(user.id))}`);
    console.log(`from ${user.name}'s account (${user.id}, ${home}) on ${host}.`);
    if (home !== 'a home of its own') {
      console.log(
        'In a shared home, the planned cooks stay with the others, and the account moves to a home of its own.',
      );
    }
    console.log('Meals cooked from its recipes go too, in any home that planned them.');
    console.log('The account, its profile, its sign-in and its agent tokens stay.');
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question('Type "nuke" to go ahead: ');
    prompt.close();
    if (answer.trim() === 'nuke') {
      await clearAccountData(user.id);
      console.log('Deleted. Pull down on the Home screen to refresh.');
    } else {
      console.log('Nothing deleted.');
    }
  } else {
    throw new Error('Usage: pnpm account:list | pnpm account:nuke <userId>');
  }
} finally {
  await db.destroy();
}
