// The API still authenticates a real personal token, scoped to this browser session.
export const ClerkProvider = ({ children }: { children: unknown }) => children;
export const tokenCache = undefined;
export const useAuth = () => ({
  isLoaded: true,
  isSignedIn: !!sessionStorage.getItem('token'),
  getToken: async () => sessionStorage.getItem('token'),
});
export const useSSO = () => ({});
export const useClerk = () => ({ signOut: () => sessionStorage.removeItem('token') });
export const useUser = () => ({ user: null });
