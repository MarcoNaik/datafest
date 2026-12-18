"use client";

import { useEffect, useRef, type ReactNode } from "react";
import styles from "./Conversions.module.css";

export function JourneyDrawer({
  profile,
  activity,
  children,
  close,
}: {
  profile: ReactNode;
  activity: ReactNode;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const drawer = ref.current;
    const opener = document.activeElement;
    drawer?.showModal();
    drawer?.focus({ preventScroll: true });
    return () => {
      drawer?.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label="Visitor journey"
      className={styles.journeyDrawer}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (
          event.target === event.currentTarget &&
          event.clientY < event.currentTarget.getBoundingClientRect().top
        ) {
          close();
        }
      }}
    >
      <div className={styles.drawerGrip} aria-hidden="true" />
      <button
        type="button"
        className={styles.drawerClose}
        aria-label="Close visitor journey"
        onClick={close}
      >
        <svg
          width={20}
          height={20}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
      <div className={styles.drawerGrid}>
        <aside className={styles.drawerProfile} aria-label="Visitor profile">
          {profile}
        </aside>
        <section className={styles.drawerTimeline} aria-label="Event history">
          {children}
        </section>
        <aside className={styles.drawerActivity} aria-label="Activity calendar">
          {activity}
        </aside>
      </div>
    </dialog>
  );
}
