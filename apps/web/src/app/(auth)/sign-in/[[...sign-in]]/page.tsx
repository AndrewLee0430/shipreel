import { SignIn } from '@clerk/nextjs';

// /sign-in: Clerk's sign-in (email, Google, GitHub as enabled in the Clerk dashboard, C1).

export default function SignInPage() {
  return <SignIn />;
}
