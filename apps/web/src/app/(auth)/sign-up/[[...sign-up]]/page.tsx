import { SignUp } from '@clerk/nextjs';

// /sign-up: Clerk's sign-up; an invitation link lands here too and joins the inviting workspace.

export default function SignUpPage() {
  return <SignUp />;
}
