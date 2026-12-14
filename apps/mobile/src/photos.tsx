import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { Animated, Modal, PanResponder, Pressable, ScrollView, View } from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Recipe, RecipePhoto, RecipeVersion } from '@feedr/core';
import { StateLine, Text } from './primitives';
import { stepNumber } from './recipe-parts';
import { useApiQuery } from './store';
import { GUTTER, sans, useColors } from './theme';

/** Dish photos first, then only the selected version's steps in cooking order. */
export function gallery(recipe: Recipe, version: RecipeVersion) {
  const photos = recipe.photos ?? [];
  return [
    ...photos.filter((p) => !p.step_id),
    ...version.steps.flatMap((step) => photos.filter((p) => p.step_id === step.id)),
  ];
}

type Gallery = { recipe: Recipe; version: RecipeVersion; photos: RecipePhoto[] };

export function PhotoButton({ stepId, compact, ...props }: Gallery & { stepId?: string; compact?: boolean }) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const count = stepId ? props.photos.filter((p) => p.step_id === stepId).length : props.photos.length;
  if (!count) return null;
  const label = stepId && count === 1 ? 'View photo' : 'View photos';
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          stepId && count === 1 ? 'View step photo' : `View ${count} ${count === 1 ? 'photo' : 'photos'}`
        }
        onPress={() => setOpen(true)}
        hitSlop={4}
        style={({ pressed }) => ({
          alignSelf: 'flex-start',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 9,
          borderColor: colors.ink3 + '99',
          borderWidth: 1,
          paddingHorizontal: compact ? 11 : 13,
          minHeight: compact ? 36 : 40,
          opacity: pressed ? 0.65 : 1,
        })}
      >
        <Image source={require('../assets/photo.svg')} tintColor={colors.accent} style={{ width: 18, height: 18 }} />
        <Text variant="note" color="ink" style={{ fontFamily: sans[500], fontSize: compact ? 14 : 15 }}>
          {label}
        </Text>
        {(!stepId || count > 1) && (
          <View style={{ borderLeftWidth: 1, borderLeftColor: colors.ink3 + '88', paddingLeft: 10 }}>
            <Text variant="chip" color="ink2" style={{ fontSize: 13 }}>
              {count}
            </Text>
          </View>
        )}
      </Pressable>
      {open && (
        <Viewer
          {...props}
          start={stepId ? props.photos.findIndex((p) => p.step_id === stepId) : 0}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Swipe between photos at normal size. A tap zooms in for inspection and dragging then pans. */
function ZoomPhoto({ url, move, retry }: { url: string; move: (by: number) => void; retry: () => void }) {
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [offset] = useState(() => new Animated.ValueXY());
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  function toggle() {
    setOrigin({ x: 0, y: 0 });
    offset.setValue({ x: 0, y: 0 });
    setZoom(!zoom);
  }
  function pan(dx: number, dy: number) {
    const clamp = (v: number, size: number) => Math.max(-size / 2, Math.min(size / 2, v));
    return {
      x: clamp(origin.x + dx, bounds.width),
      y: clamp(origin.y + dy, bounds.height),
    };
  }
  const gestures = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderMove: (_, g) => {
      if (zoom) offset.setValue(pan(g.dx, g.dy));
    },
    onPanResponderRelease: (_, g) => {
      if (Math.hypot(g.dx, g.dy) < 8) toggle();
      else if (zoom) setOrigin(pan(g.dx, g.dy));
      else if (Math.abs(g.dx) > 40 && Math.abs(g.dx) > Math.abs(g.dy)) move(g.dx < 0 ? 1 : -1);
    },
  });
  if (failed)
    return (
      <StateLine
        text="Couldn’t load photo"
        onRetry={() => {
          setFailed(false);
          retry();
        }}
      />
    );
  return (
    <View
      {...gestures.panHandlers}
      accessible
      accessibilityRole="button"
      accessibilityLabel={zoom ? 'Zoom out' : 'Zoom in'}
      onAccessibilityTap={toggle}
      style={{ flex: 1, overflow: 'hidden' }}
      onLayout={(e) => {
        setBounds(e.nativeEvent.layout);
      }}
    >
      <Animated.View
        pointerEvents="none"
        style={{ flex: 1, transform: [...offset.getTranslateTransform(), { scale: zoom ? 2 : 1 }] }}
      >
        <Image source={{ uri: url }} contentFit="contain" style={{ flex: 1 }} onError={() => setFailed(true)} />
      </Animated.View>
    </View>
  );
}

function Viewer({ recipe, version, photos, start, close }: Gallery & { start: number; close: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [selected, setSelected] = useState(start);
  const index = Math.min(selected, photos.length - 1);
  const rail = useRef<ComponentRef<typeof ScrollView>>(null);
  const query = useApiQuery<{ id: string; url: string }[]>(['photos', recipe.id], `/recipes/${recipe.id}/photos`);
  const current = photos[index]!;
  const step = version.steps.find((s) => s.id === current.step_id);
  const urlFor = (p: RecipePhoto) => query.data?.find((link) => link.id === p.id)?.url;
  const url = urlFor(current);
  const move = (by: number) => setSelected((index + by + photos.length) % photos.length);
  useEffect(() => {
    rail.current?.scrollTo({ x: Math.max(0, index - 1) * 64, animated: false });
  }, [index]);
  return (
    <Modal visible presentationStyle="fullScreen" onRequestClose={close}>
      <View
        style={{
          flex: 1,
          backgroundColor: colors.bg,
          paddingTop: insets.top,
          paddingBottom: Math.max(insets.bottom, 16),
        }}
      >
        <View
          style={{
            paddingHorizontal: GUTTER,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            height: 60,
          }}
        >
          <Text variant="label" color="ink2">
            Photo {stepNumber(index)} / {String(photos.length).padStart(2, '0')}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close photos" hitSlop={12} onPress={close}>
            <Text variant="label" color="ink">
              Close ✕
            </Text>
          </Pressable>
        </View>
        <View style={{ flex: 1, justifyContent: 'center' }}>
          {url ? (
            <ZoomPhoto key={current.id + url} url={url} move={move} retry={() => void query.refetch()} />
          ) : query.isFetching ? (
            <StateLine text="Loading…" />
          ) : (
            <StateLine text="Couldn’t load photo" onRetry={() => void query.refetch()} />
          )}
        </View>
        <View style={{ paddingHorizontal: GUTTER, paddingVertical: 20, gap: 5 }}>
          <Text variant="label" color="accent">
            {step ? `Step ${stepNumber(step.position)}` : 'Finished dish'}
          </Text>
          <Text variant="featureTitle" numberOfLines={2}>
            {recipe.title}
          </Text>
          {current.caption && <Text variant="subtitle">{current.caption}</Text>}
        </View>
        {photos.length > 1 && (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: 12,
              justifyContent: 'space-between',
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous photo"
              onPress={() => move(-1)}
              style={{ padding: 12 }}
            >
              <Text variant="dayName">←</Text>
            </Pressable>
            <ScrollView
              ref={rail}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexShrink: 1, flexGrow: 0 }}
              contentContainerStyle={{ gap: 8 }}
            >
              {photos.map((p, i) => (
                <Pressable
                  key={p.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Photo ${i + 1}`}
                  accessibilityState={{ selected: i === index }}
                  onPress={() => setSelected(i)}
                  style={{
                    borderBottomWidth: 2,
                    borderBottomColor: i === index ? colors.accent : 'transparent',
                    paddingBottom: 4,
                    opacity: i === index ? 1 : 0.6,
                  }}
                >
                  <Image source={urlFor(p)} style={{ width: 56, height: 44, backgroundColor: colors.bgRaised }} />
                </Pressable>
              ))}
            </ScrollView>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next photo"
              onPress={() => move(1)}
              style={{ padding: 12 }}
            >
              <Text variant="dayName">→</Text>
            </Pressable>
          </View>
        )}
      </View>
    </Modal>
  );
}
