import { redirect } from "next/navigation";

// Flying Free is the product; the general chat workbench is at /chat.
export default function Home() {
  redirect("/studio");
}
