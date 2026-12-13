import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ConfirmMove } from '../../confirm-move';
import { BackLink, Field, Gutter, PageHead, PrimaryButton, Screen, Text, TopBar } from '../../primitives';

export default function Join() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  return <JoinForm key={code} initial={typeof code === 'string' ? code : ''} />;
}

function JoinForm({ initial }: { initial: string }) {
  const [input, setInput] = useState(initial);
  const [preview, setPreview] = useState(!!initial);
  const code = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (preview) return <ConfirmMove code={code} onEdit={() => setPreview(false)} />;
  return (
    <Screen>
      <TopBar left={<BackLink label="Account" fallback="/account" />} right={<Text variant="label">Join</Text>} />
      <PageHead title="Join a home" />
      <Gutter>
        <Field
          label="Invite code"
          value={input}
          onChangeText={setInput}
          autoCapitalize="characters"
          autoCorrect={false}
          placeholder="K7PM Q2XD"
          returnKeyType="done"
        />
        <PrimaryButton
          label="Continue"
          disabled={code.length !== 8}
          onPress={() => setPreview(true)}
          style={{ marginTop: 24 }}
        />
      </Gutter>
    </Screen>
  );
}
