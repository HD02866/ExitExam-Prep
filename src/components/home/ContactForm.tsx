'use client';

import React, { useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { submitPublicContactMessage } from '@/actions/contact';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';

interface ContactFormProps {
  defaultName?: string;
  defaultEmail?: string;
}

export function ContactForm({
  defaultName = '',
  defaultEmail = '',
}: ContactFormProps) {
  const [fullName, setFullName] = useState(defaultName);
  const [email, setEmail] = useState(defaultEmail);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (inFlightRef.current) return;

    setSuccessMessage(null);
    setErrorMessage(null);

    if (fullName.trim().length < 2) {
      setErrorMessage('Please enter your full name (at least 2 characters).');
      return;
    }
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (subject.trim().length < 3) {
      setErrorMessage('Please enter a subject (at least 3 characters).');
      return;
    }
    if (message.trim().length < 10) {
      setErrorMessage('Please enter a message of at least 10 characters.');
      return;
    }

    inFlightRef.current = true;
    setIsSubmitting(true);
    try {
      const fd = new FormData();
      fd.set('fullName', fullName);
      fd.set('email', email);
      fd.set('subject', subject);
      fd.set('message', message);
      fd.set('website', website);

      const res = await submitPublicContactMessage(null, fd);
      if (res.success) {
        setSuccessMessage(
          res.message ||
            'Thank you. Your message has been received and saved for our administrative team.'
        );
        setSubject('');
        setMessage('');
        if (!defaultName) setFullName('');
        if (!defaultEmail) setEmail('');
      } else {
        setErrorMessage(res.error || 'Unable to send your message. Please try again.');
      }
    } catch {
      setErrorMessage('Unable to send your message right now. Please try again shortly.');
    } finally {
      inFlightRef.current = false;
      setIsSubmitting(false);
    }
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 sm:p-8">
      {successMessage && (
        <Alert type="success" message={successMessage} className="mb-6" />
      )}

      {errorMessage && (
        <Alert type="error" message={errorMessage} className="mb-6" />
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {/* Honeypot field hidden from users and assistive tech */}
        <div className="hidden" aria-hidden="true">
          <label htmlFor="contact-website">Website</label>
          <input
            id="contact-website"
            name="website"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            id="contact-fullName"
            name="fullName"
            label="Full Name"
            type="text"
            autoComplete="name"
            maxLength={120}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Your full name"
            disabled={isSubmitting}
            required
          />

          <Input
            id="contact-email"
            name="email"
            label="Email Address"
            type="email"
            autoComplete="email"
            maxLength={254}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@university.edu"
            disabled={isSubmitting}
            required
          />
        </div>

        <Input
          id="contact-subject"
          name="subject"
          label="Subject"
          type="text"
          maxLength={160}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder="How can we help you?"
          disabled={isSubmitting}
          required
        />

        <div className="w-full">
          <label
            htmlFor="contact-message"
            className="block text-sm font-semibold text-slate-800 mb-1.5 cursor-pointer"
          >
            Message
            <span className="text-rose-500 ml-1" aria-hidden="true">*</span>
          </label>
          <textarea
            id="contact-message"
            name="message"
            rows={5}
            maxLength={2000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Write your message here..."
            disabled={isSubmitting}
            required
            className="input-glow w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] disabled:bg-slate-50 disabled:text-slate-500 resize-y"
          />
          <p className="mt-1.5 text-xs text-slate-500 text-right">
            {message.length}/2000 characters
          </p>
        </div>

        <div className="pt-1 flex justify-end">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            isLoading={isSubmitting}
            disabled={isSubmitting}
            className="w-full sm:w-auto"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            {isSubmitting ? 'Sending...' : 'Send Message'}
          </Button>
        </div>
      </form>
    </div>
  );
}
