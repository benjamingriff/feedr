import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Me, ShoppingItem } from '@feedr/core';
import { API_URL, useApiQuery } from './store';

/** The API combines catalogues by name. The first ingredient id can change with the plan. */
export const tickKey = (item: ShoppingItem) => item.ingredient.trim().toLowerCase();

/**
 * Shopping ticks for one week: ingredient names kept on the device, per API, account and home. They go
 * through the query cache so Home's count follows the shopping list.
 */
export function useTicks(weekStart: string) {
  const client = useQueryClient();
  const me = useApiQuery<Me>(['me'], '/me');
  const storageKey = `feedr.ticks:${API_URL}:${me.data?.id}:${me.data?.home.id}:${weekStart}`;
  const queryKey = ['ticks', storageKey];
  const query = useQuery({
    queryKey,
    enabled: !!me.data,
    queryFn: async () => JSON.parse((await AsyncStorage.getItem(storageKey)) ?? '[]') as string[],
    staleTime: Infinity,
  });
  return {
    me,
    ticked: query.data ?? [],
    /** False until the saved ticks have been read, so a tap can't overwrite them. */
    ready: query.data !== undefined,
    set(names: string[]) {
      client.setQueryData(queryKey, names);
      void AsyncStorage.setItem(storageKey, JSON.stringify(names));
    },
  };
}
