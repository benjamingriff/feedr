import { useState } from 'react';
import { AccessibilityInfo, Pressable, Text as RNText, View } from 'react-native';
import { useSSO } from '@clerk/expo';
import { Image } from 'expo-image';
import { ErrorLine, Gutter, PageHead, PrimaryButton, Screen, StateLine, Text, TopBar } from './primitives';
import { API_URL, useStore } from './store';

/** Runs an async action for a form, tracking whether it's busy and what went wrong. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

const brands = {
  apple: { strategy: 'oauth_apple', title: 'Continue with Apple', name: 'Apple' },
  google: { strategy: 'oauth_google', title: 'Continue with Google', name: 'Google' },
} as const;
type Brand = keyof typeof brands;

/**
 * Keep the providers' colours in both themes. Fix the title at 14pt so it stays about 43% of
 * the 33pt visible button height, with a 44pt tap target. Apple's SVG includes its own padding
 * and fills the visible height. Both logos line up with Google's 16pt inset and 12pt title gap.
 */
function BrandButton({ brand, onPress, disabled }: { brand: Brand; onPress: () => void; disabled: boolean }) {
  const { title } = brands[brand];
  const apple = brand === 'apple';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      aria-disabled={disabled}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        height: 44,
        justifyContent: 'center',
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      <View style={{ height: 33, flexDirection: 'row', alignItems: 'center', backgroundColor: '#ffffff' }}>
        <View style={{ width: 48, paddingLeft: 4, alignItems: 'center' }}>
          <Image
            source={apple ? require('../assets/sign-in/apple-logo.svg') : require('../assets/sign-in/google-g.png')}
            contentFit="contain"
            style={apple ? { width: 30, height: 33 } : { width: 20, height: 20 }}
          />
        </View>
        <RNText
          allowFontScaling={false}
          style={{
            fontFamily: 'GoogleSans_500Medium',
            fontSize: 14,
            lineHeight: 20,
            color: apple ? '#000000' : '#1f1f1f',
          }}
        >
          {title}
        </RNText>
        {/* Keep the stroke inside the edge without shrinking the Apple artwork. */}
        <View
          style={{ position: 'absolute', inset: 0, borderWidth: 1, borderColor: '#747775', pointerEvents: 'none' }}
        />
      </View>
    </Pressable>
  );
}

/**
 * Apple or Google sign-in through Clerk's browser flow (works in Expo Go), then the feedr account
 * for that session. The first sign-in creates the account on the API.
 */
function SocialSignIn() {
  const { startSSOFlow } = useSSO();
  const { clerk, connect, disconnect } = useStore();
  const { busy, error, run } = useAction();
  const [brand, setBrand] = useState<Brand>('apple');
  // Signed in to Clerk already (e.g. feedr was unreachable last time): just finish.
  if (clerk?.signedIn)
    return (
      <>
        <PrimaryButton label={busy ? 'Signing in…' : 'Continue'} disabled={busy} onPress={() => void run(connect)} />
        <ErrorLine error={error} />
      </>
    );

  function signIn(next: Brand) {
    setBrand(next);
    // Announce the chosen method while both buttons are disabled.
    AccessibilityInfo.announceForAccessibility(`Signing in with ${brands[next].name}`);
    void run(async () => {
      // Signed out, so any saved account is from a session that ended outside Sign out (it
      // expired, say). Forget it, so this sign-in can't reopen it before /me answers.
      await disconnect();
      const { createdSessionId, setActive, signUp } = await startSSOFlow({ strategy: brands[next].strategy });
      if (createdSessionId && setActive) {
        await setActive({ session: createdSessionId });
        await connect();
      } else if (signUp?.status === 'missing_requirements') {
        throw new Error(`We need a few more details to finish sign-up: ${signUp.missingFields.join(', ')}.`);
      }
      // Otherwise the browser was closed: nothing to do.
    });
  }

  // The brands' titles can't change, so progress shows on a line underneath instead.
  return (
    <>
      {/* The two tap targets include 11pt of vertical padding between the visible buttons. */}
      <View style={{ gap: 1 }}>
        <BrandButton brand="apple" disabled={busy} onPress={() => signIn('apple')} />
        <BrandButton brand="google" disabled={busy} onPress={() => signIn('google')} />
      </View>
      {busy && (
        <Text variant="label" style={{ paddingTop: 16 }}>
          Signing in with {brands[brand].name}…
        </Text>
      )}
      <ErrorLine error={error} />
    </>
  );
}

/**
 * The first screen. The API address and Clerk key come from the build's environment, so
 * there is nothing to type here. A build missing either can't sign anyone in, and says so.
 */
export function Connect() {
  const { clerk, error } = useStore();
  return (
    <Screen>
      <TopBar />
      <PageHead title="Sign in" lede="Your meal plan, cookbook and shopping list, kept up to date by your agent." />
      {clerk && API_URL ? (
        <Gutter>
          <SocialSignIn />
          <ErrorLine error={error} />
          <Text variant="secondary" style={{ paddingTop: 16 }}>
            Your first sign-in creates your feedr account.
          </Text>
        </Gutter>
      ) : (
        <StateLine text="Sign-in isn’t available right now" />
      )}
    </Screen>
  );
}
