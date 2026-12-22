import React from 'react';

interface IpopiLogoProps {
  variant?: 'light' | 'dark';
  className?: string;
}

export function IpopiLogo({
  variant = 'light',
  className = 'h-12 w-auto object-contain',
}: IpopiLogoProps) {
  const src =
    variant === 'dark' ? '/ipopi-logo-dark.png?v=3' : '/ipopi-logo.png?v=3';

  return (
    <img
      src={src}
      alt="Ipopi Dental Quest"
      className={className}
    />
  );
}
