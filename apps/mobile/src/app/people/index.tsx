import { router } from 'expo-router';
import { DEFAULT_DAILY_KCAL, type Person } from '@feedr/core';
import { num } from '../../format';
import { ArrowLane, BackLink, Fill, Gutter, PageHead, QueryState, Row, Screen, Text, TopBar } from '../../primitives';
import { useApiQuery, useStore } from '../../store';

/** Who you cook for. Agent tokens and signing out live on Account. */
export default function People() {
  const { connection } = useStore();
  const query = useApiQuery<Person[]>(['people'], '/people');
  const people = [...(query.data ?? [])].sort(
    (a, b) => Number(b.user_id === connection?.userId) - Number(a.user_id === connection?.userId),
  );
  return (
    <Screen refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <TopBar left={<BackLink label="Home" />} />
      <PageHead title="People" lede="Who you cook for. Each person sets their own targets." />
      <QueryState query={query} />
      <Gutter>
        {people.map((person, i) => {
          const mine = person.user_id === connection?.userId;
          return (
            <Row
              key={person.id}
              last={i === people.length - 1}
              align="center"
              gap={8}
              label={`Edit ${person.name}`}
              onPress={mine ? () => router.push({ pathname: '/people/[id]', params: { id: person.id } }) : undefined}
            >
              <Fill style={{ gap: 1 }}>
                <Text variant="itemName">{person.name}</Text>
                <Text variant="secondary">
                  {[
                    person.daily_kcal == null
                      ? `${num(DEFAULT_DAILY_KCAL)} kcal (default)`
                      : `${num(person.daily_kcal)} kcal`,
                    person.daily_protein_g != null && `${num(person.daily_protein_g)} g protein`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}{' '}
                  a day
                </Text>
              </Fill>
              <Text variant="tag" color={mine ? 'accent' : 'ink3'} style={{ maxWidth: '30%' }} numberOfLines={1}>
                {mine ? 'You' : `${person.name}’s`}
              </Text>
              {mine && <ArrowLane />}
            </Row>
          );
        })}
        {query.data && (
          <Text variant="note" style={{ marginTop: 18 }}>
            Invite people from{' '}
            <Text variant="note" color="accent" accessibilityRole="link" onPress={() => router.push('/account')}>
              Account
            </Text>
            . They join with their own login.
          </Text>
        )}
      </Gutter>
    </Screen>
  );
}
