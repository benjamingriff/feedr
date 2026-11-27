import { LayoutAnimation, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { countName, type ShoppingItem, type ShoppingList } from '@feedr/core';
import { addDays, monday, today, weekRange } from '../dates';
import { amount, capitalise } from '../format';
import {
  BackLink,
  GroupLabel,
  Gutter,
  Lane,
  PageHead,
  QueryState,
  Screen,
  SectionHeader,
  StateLine,
  Text,
  TextAction,
  TopBar,
} from '../primitives';
import { IngredientRow } from '../recipe-parts';
import { useApiQuery } from '../store';
import { sans, useColors } from '../theme';
import { tickKey, useTicks } from '../ticks';

/** The 20×20 box in the 32 lane: outlined, or accent with a tick. */
function Checkbox({ ticked }: { ticked: boolean }) {
  const colors = useColors();
  return (
    <Lane size="checkbox" style={{ height: 22, justifyContent: 'center' }}>
      <View
        style={{
          width: 20,
          height: 20,
          alignItems: 'center',
          justifyContent: 'center',
          ...(ticked ? { backgroundColor: colors.accentFill } : { borderWidth: 1, borderColor: colors.ink3 }),
        }}
      >
        {ticked && (
          <Text variant="secondary" color="onAccent" style={{ fontFamily: sans[600], fontSize: 13, lineHeight: 16 }}>
            ✓
          </Text>
        )}
      </View>
    </Lane>
  );
}

/** Amounts in different unit families are joined, then any that couldn't be added up: "200 g + a handful". */
const itemAmount = (item: ShoppingItem) =>
  [...item.amounts.map((a) => amount(a.quantity, a.unit)), ...item.unquantified].join(' + ');

/** "Eggs" when the list counts more than one. */
const itemName = (item: ShoppingItem) =>
  capitalise(countName(item.ingredient, item.amounts.find((a) => !a.unit)?.quantity ?? null, null));

/**
 * The week's shopping, grouped by aisle. `week` is the Monday to show; it defaults to this week.
 * Ticks stay on the device. A ticked item moves to Ready at the bottom (already in the cupboard or
 * in the trolley), and unticking it puts it back in its aisle.
 */
export default function Shopping() {
  const params = useLocalSearchParams<{ week?: string }>();
  const thisWeek = monday(today());
  const start = params.week ? monday(params.week) : thisWeek;
  const query = useApiQuery<ShoppingList>(['shopping', start], `/shopping?start=${start}&end=${addDays(start, 6)}`);
  const { ticked, ready, set } = useTicks(start, query.data?.home_id);

  const items = query.data?.items ?? [];
  // The API sorts by aisle then name, so both lists keep that order.
  const toGet = items.filter((i) => !ticked.includes(tickKey(i)));
  const got = items.filter((i) => ticked.includes(tickKey(i)));
  const aisles = [...new Set(toGet.map((i) => i.aisle))];
  // One ease as a row moves between the aisles and Ready, so you can see where it went.
  const update = (names: string[]) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    set(names);
  };
  const toggle = (name: string) => update(ticked.includes(name) ? ticked.filter((t) => t !== name) : [...ticked, name]);

  const row = (item: ShoppingItem, isTicked: boolean, last: boolean) => (
    <IngredientRow
      key={tickKey(item)}
      quantity={itemAmount(item)}
      name={itemName(item)}
      detail={item.recipes.join(' · ')}
      tag={item.optional ? 'Optional' : undefined}
      struck={isTicked}
      checked={isTicked}
      last={last}
      onPress={ready ? () => toggle(tickKey(item)) : undefined}
      trailing={<Checkbox ticked={isTicked} />}
    />
  );

  return (
    <Screen refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <TopBar left={<BackLink label="Home" />} right={<Text variant="label">{weekRange(start)}</Text>} />
      <PageHead
        title="Shopping list"
        lede={`${start === thisWeek ? "This week's plan" : `The plan for ${weekRange(start)}`}, grouped by aisle.`}
      />
      <QueryState query={query} />
      {query.data && !items.length && <StateLine text="Nothing planned" />}
      {items.length > 0 && (
        <Gutter>
          <SectionHeader title={toGet.length ? `${toGet.length} to get` : 'Nothing left to get'} gap={4} />
          {aisles.map((aisle, a) => {
            const group = toGet.filter((i) => i.aisle === aisle);
            return (
              <View key={aisle}>
                <GroupLabel label={aisle} first={a === 0} />
                {/* The last row of the list closes it; a group label closes the others. */}
                {group.map((item, i) => row(item, false, a === aisles.length - 1 && i === group.length - 1))}
              </View>
            );
          })}
        </Gutter>
      )}
      {got.length > 0 && (
        <Gutter style={{ paddingTop: 36 }}>
          <SectionHeader
            title={`Ready · ${got.length}`}
            right={<TextAction label="Clear ticks" onPress={() => update([])} style={{ alignSelf: 'auto' }} />}
            gap={14}
          />
          {got.map((item, i) => row(item, true, i === got.length - 1))}
        </Gutter>
      )}
    </Screen>
  );
}
