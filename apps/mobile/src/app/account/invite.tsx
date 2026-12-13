import { useState } from 'react';
import { Share, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { createURL } from 'expo-linking';
import type { HomeInvite } from '@feedr/core';
import { stampDate } from '../../dates';
import {
  BackLink,
  ErrorLine,
  Gutter,
  PageHead,
  PrimaryButton,
  QueryState,
  Screen,
  Text,
  TextAction,
  TopBar,
} from '../../primitives';
import { useStore } from '../../store';
import { mono } from '../../theme';

export default function Invite() {
  const { api, connection } = useStore();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  // One code per visit. Returning from the share sheet mustn't issue another.
  const invite = useQuery({
    queryKey: ['invite', connection?.userId],
    queryFn: () => api<HomeInvite>('/home/invites', {}),
    staleTime: 'static',
    gcTime: 0,
    retry: false,
  });
  const { code, expires_at } = invite.data ?? {};
  async function share(value: string) {
    setError('');
    try {
      const link = createURL('account/join', { queryParams: { code: value } });
      await Share.share({ message: `Join my home on feedr with code ${value}\n${link}` });
    } catch {
      setError('Couldn’t share the invite. Copy the code instead.');
    }
  }
  return (
    <Screen>
      <TopBar left={<BackLink label="Account" fallback="/account" />} right={<Text variant="label">Invite</Text>} />
      <PageHead
        title="Invite to your home"
        lede="They keep their own login and cookbook. Once they join, you plan together."
      />
      <QueryState query={invite} />
      {code && expires_at && (
        <Gutter style={{ paddingTop: 12 }}>
          <Text
            variant="pageTitle"
            selectable
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{ fontFamily: mono[500], letterSpacing: 4, fontSize: 40, lineHeight: 52 }}
          >
            {code.slice(0, 4)} {code.slice(4)}
          </Text>
          <Text variant="label" style={{ marginTop: 8 }}>
            Works once · until {stampDate(expires_at)}
          </Text>
          <PrimaryButton
            label="Share invite"
            onPress={() => void share(code)}
            disabled={invite.isFetching}
            style={{ marginTop: 24 }}
          />
          <View style={{ flexDirection: 'row', gap: 24, marginTop: 20 }}>
            <TextAction
              label={copied ? 'Copied' : 'Copy code'}
              disabled={invite.isFetching}
              onPress={() =>
                void Clipboard.setStringAsync(code)
                  .then(() => setCopied(true))
                  .catch(() => setError('Couldn’t copy. Select the code above.'))
              }
            />
            <TextAction
              label={invite.isFetching ? 'Creating…' : 'New code'}
              disabled={invite.isFetching}
              onPress={() => {
                setCopied(false);
                setError('');
                void invite.refetch();
              }}
            />
          </View>
          <ErrorLine error={invite.error ?? error} />
        </Gutter>
      )}
    </Screen>
  );
}
