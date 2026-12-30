/* Firebase Cloud Messaging service worker */
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyBTmfY9ekMzdKB4akvXhV8oWnBQufAoY3k',
  authDomain: 'ochered-cargo.firebaseapp.com',
  databaseURL: 'https://ochered-cargo-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'ochered-cargo',
  messagingSenderId: '987486741774',
  appId: '1:987486741774:web:cc9d3170def286ff18a35f'
});

const messaging = firebase.messaging();
