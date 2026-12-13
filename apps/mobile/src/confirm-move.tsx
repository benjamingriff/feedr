import { View } from 'react-native';
import { router } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomePreview, Me } from '@feedr/core';
import {
  BackLink,
  ErrorLine,
  Fill,
  Gutter,
  PageHead,
  PrimaryButton,
  Row,
  Screen,
  SectionHeader,
  StateLine,
  Text,
  TextAction,
  TopBar,
} from './primitives';
import { useStore } from './store';

function Summary({ title, first, second }: { title: string; first: string; second: string }) {
  return (
    <Fill>
      <SectionHeader title={title} ruled />
      <Row rule={false}>
        <Text variant="note" style={{ flexShrink: 1 }}>
          {first}
        </Text>
      </Row>
      <Row last>
        <Text variant="note" style={{ flexShrink: 1 }}>
          {second}
        </Text>
      </Row>
    </Fill>
  );
}

/** Links and typed codes both stop here. Only the explicit confirmation moves the account. */
export function ConfirmMove({ code, onEdit }: { code: string | null; onEdit?: () => void }) {
  const { api, connection } = useStore();
  const client = useQueryClient();
  const leaving = code === null;
  const preview = useQuery({
    queryKey: ['home-preview', connection?.userId, code],
    queryFn: () => api<HomePreview>('/home/preview', { code }),
    retry: false,
    gcTime: 0,
  });
  const move = useMutation({
    mutationFn: async (fromHome: string) => {
      try {
        await api(leaving ? '/home/leave' : '/home/join', { code });
      } catch (error) {
        // The move may have committed before the connection dropped. Never replay it automatically.
        const current = await api<Me>('/me').catch(() => null);
        if (!current || current.home.id === fromHome) throw error;
      }
    },
    onSuccess: () => {
      // A link can open over any screen. Drop the old stack and its data together so Back
      // can't reopen the previous home's meals or refetch them with the new membership.
      client.clear();
      if (router.canDismiss()) router.dismissAll();
      router.replace('/account');
    },
  });
  const data = preview.data;
  return (
    <Screen>
      <TopBar
        left={!move.isPending && <BackLink label="Account" fallback="/account" />}
        right={<Text variant="label">{leaving ? 'Leave' : 'Join'}</Text>}
      />
      {preview.isPending && <StateLine text="Loading…" />}
      {data && (
        <>
          <PageHead title={leaving ? 'Leave this home?' : `Join ${data.host}’s home?`} />
          <Gutter>
            <View style={{ flexDirection: 'row', gap: 18 }}>
              <Summary
                title="Comes with you"
                first={`${data.recipes} ${data.recipes === 1 ? 'recipe' : 'recipes'}`}
                second="Your profile"
              />
              <Summary
                title="Stays behind"
                first={`${data.services} planned ${data.services === 1 ? 'dish' : 'dishes'}`}
                second="Your shopping list"
              />
            </View>
            <Text variant="note" style={{ marginVertical: 20 }}>
              {leaving
                ? 'You’ll start with an empty plan of your own.'
                : `You’ll share ${data.host}’s plan. Everyone in the home can see your recipes and profile. Only you can change them.`}
            </Text>
            {data.services > 0 && (
              <Text variant="note" style={{ marginBottom: 20 }}>
                You’ll lose access to this plan. If others stay, they’ll lose your upcoming portions and future dishes
                from your recipes.
              </Text>
            )}
            <PrimaryButton
              label={leaving ? 'Leave home' : 'Join home'}
              onPress={() => move.mutate(data.current_home_id)}
              disabled={move.isPending}
            />
          </Gutter>
        </>
      )}
      <Gutter>
        <ErrorLine error={preview.error ?? move.error} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24, marginTop: 20 }}>
          {onEdit && <TextAction label="Change code" onPress={onEdit} disabled={move.isPending} />}
          {preview.error && <TextAction label="Try again" onPress={() => void preview.refetch()} />}
          <TextAction label="Not now" disabled={move.isPending} onPress={() => router.dismissTo('/account')} />
        </View>
      </Gutter>
    </Screen>
  );
}
