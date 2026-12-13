import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ShoppingItem } from '@feedr/core';
import { API_URL, useStore } from './store';

/** The API combines catalogues by name. The first ingredient id can change with the plan. */
export const tickKey = (item: ShoppingItem) => item.ingredient.trim().toLowerCase();

/**
 * Shopping ticks for one week: ingredient names kept on the device, per API, account and home. They go
 * through the query cache so Home's count follows the shopping list.
 */
export function useTicks(weekStart: string, homeId: string | undefined) {
  const client = useQueryClient();
  const { connection } = useStore();
  const storageKey = `feedr.ticks:${API_URL}:${connection?.userId}:${homeId}:${weekStart}`;
  const queryKey = ['ticks', storageKey];
  const query = useQuery({
    queryKey,
    enabled: !!connection && !!homeId,
    queryFn: async () => JSON.parse((await AsyncStorage.getItem(storageKey)) ?? '[]') as string[],
    staleTime: Infinity,
  });
  return {
    ticked: query.data ?? [],
    /** False until the saved ticks have been read, so a tap can't overwrite them. */
    ready: query.data !== undefined,
    set(names: string[]) {
      client.setQueryData(queryKey, names);
      void AsyncStorage.setItem(storageKey, JSON.stringify(names));
    },
  };
}
