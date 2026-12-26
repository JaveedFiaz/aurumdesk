import Link from 'next/link';

export default function NotFound() {
  return <p>This page does not exist. <Link className="underline" href="/">Go to the overview</Link></p>;
}
